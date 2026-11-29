//! In-app console: a bounded, in-memory log of what PaperDock does with the
//! devices. Every line is mirrored to stderr and streamed to the window as a
//! `console-entry` event; the window asks for the backlog when it opens.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// Lines kept for the window; older ones are dropped.
const CAPACITY: usize = 500;

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Warn,
    Error,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: u64,
    /// Unix time in milliseconds.
    pub time: u64,
    pub level: Level,
    /// Area: ipp, escl, ledm, wsscan, print, scan, probe, discovery.
    pub source: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<Request>,
}

/// One HTTP exchange with a device.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub method: String,
    pub url: String,
    /// What was asked, when the URL doesn't say (IPP operation, SOAP action).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
    /// HTTP status; absent when no answer came.
    pub status: Option<u16>,
    pub sent: u64,
    pub received: u64,
    pub ms: u64,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static BUFFER: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Start streaming lines to the window.
pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// Send an event to the window (no-op before `init`, e.g. in tests).
pub fn emit<S: Serialize + Clone>(event: &str, payload: S) {
    if let Some(app) = APP.get() {
        let _ = app.emit(event, payload);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn push(level: Level, source: &'static str, message: String, request: Option<Request>) {
    eprintln!("[{source}] {message}");
    let entry = Entry { id: NEXT_ID.fetch_add(1, Ordering::Relaxed), time: now_ms(), level, source, message, request };
    {
        let mut buf = BUFFER.lock().unwrap_or_else(|e| e.into_inner());
        if buf.len() >= CAPACITY {
            buf.pop_front();
        }
        buf.push_back(entry.clone());
    }
    emit("console-entry", entry);
}

pub fn entries() -> Vec<Entry> {
    BUFFER.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect()
}

pub fn clear() {
    BUFFER.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

macro_rules! log_info {
    ($src:literal, $($arg:tt)*) => {
        $crate::console::push($crate::console::Level::Info, $src, format!($($arg)*), None)
    };
}
macro_rules! log_warn {
    ($src:literal, $($arg:tt)*) => {
        $crate::console::push($crate::console::Level::Warn, $src, format!($($arg)*), None)
    };
}
macro_rules! log_error {
    ($src:literal, $($arg:tt)*) => {
        $crate::console::push($crate::console::Level::Error, $src, format!($($arg)*), None)
    };
}

/// "1.4 MB", "180 B".
pub fn size(n: u64) -> String {
    match n {
        n if n >= 1_000_000 => format!("{:.1} MB", n as f64 / 1e6),
        n if n >= 1_000 => format!("{:.0} KB", n as f64 / 1e3),
        n => format!("{n} B"),
    }
}

/// A device's answer, read in full.
pub struct Reply {
    pub status: reqwest::StatusCode,
    pub headers: reqwest::header::HeaderMap,
    pub body: bytes::Bytes,
}

/// Send a request and read the answer, recording the exchange. `sent` is
/// the body size when the request can't tell (a streamed body).
pub async fn exchange(
    source: &'static str,
    operation: Option<&str>,
    rb: reqwest::RequestBuilder,
    sent: Option<u64>,
) -> crate::error::Result<Reply> {
    let (client, req) = rb.build_split();
    let req = req?;
    let method = req.method().to_string();
    let url = req.url().to_string();
    let sent = sent.or_else(|| req.body().and_then(|b| b.as_bytes()).map(|b| b.len() as u64)).unwrap_or(0);
    let started = Instant::now();
    let result = async {
        let resp = client.execute(req).await?;
        let status = resp.status();
        let headers = resp.headers().clone();
        let body = resp.bytes().await?;
        Ok::<_, reqwest::Error>(Reply { status, headers, body })
    }
    .await;
    let ms = started.elapsed().as_millis() as u64;
    let (status, received) = match &result {
        Ok(r) => (Some(r.status.as_u16()), r.body.len() as u64),
        Err(e) => (e.status().map(|s| s.as_u16()), 0),
    };
    let what = operation.map(|o| format!("{o} ")).unwrap_or_default();
    let (level, message) = match &result {
        Ok(r) => (
            if r.status.is_success() { Level::Info } else { Level::Warn },
            format!(
                "{what}{method} {url} → {} ({} sent, {} received, {ms} ms)",
                r.status.as_u16(),
                size(sent),
                size(received)
            ),
        ),
        Err(e) => {
            let why = if e.is_timeout() {
                "timed out"
            } else if e.is_connect() {
                "can't connect"
            } else {
                "network error"
            };
            (Level::Error, format!("{what}{method} {url} → {why} after {ms} ms: {e}"))
        }
    };
    let request = Request { method, url, operation: operation.map(str::to_string), status, sent, received, ms };
    push(level, source, message, Some(request));
    Ok(result?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_latest_lines() {
        clear();
        for i in 0..CAPACITY + 10 {
            push(Level::Info, "test", format!("line {i}"), None);
        }
        // Other tests may log meanwhile: look at this test's lines only.
        let e = entries();
        assert_eq!(e.len(), CAPACITY);
        let mine: Vec<_> = e.iter().filter(|x| x.source == "test").collect();
        assert_eq!(mine.last().unwrap().message, format!("line {}", CAPACITY + 9));
        assert!(e.windows(2).all(|w| w[0].id < w[1].id));
    }

    #[test]
    fn sizes_read_well() {
        assert_eq!(size(180), "180 B");
        assert_eq!(size(132_000), "132 KB");
        assert_eq!(size(1_391_311), "1.4 MB");
    }
}
