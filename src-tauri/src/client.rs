use std::time::Duration;

use crate::console;
use crate::error::{Error, Result};

/// Thin HTTP wrapper bound to one printer host.
#[derive(Clone)]
pub struct Printer {
    http: reqwest::Client,
    base: String,
    escl_root: String,
}

pub struct Created {
    pub location: Option<String>,
}

impl Printer {
    pub fn new(host: &str) -> Result<Self> {
        let host = host.trim().trim_end_matches('/');
        if host.is_empty() {
            return Err(Error::invalid("host_empty"));
        }
        let base = if host.starts_with("http://") || host.starts_with("https://") {
            host.to_string()
        } else {
            format!("http://{host}")
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(5))
            // Old embedded servers match header names case-sensitively (see ipp.rs).
            .http1_title_case_headers()
            .build()?;
        Ok(Self { http, base, escl_root: "/eSCL".into() })
    }

    /// eSCL resource root (`rs` TXT record), e.g. `eSCL` or `/scan/eSCL`.
    pub fn with_escl_root(mut self, root: Option<&str>) -> Self {
        if let Some(r) = root.map(|r| r.trim().trim_matches('/')).filter(|r| !r.is_empty()) {
            self.escl_root = format!("/{r}");
        }
        self
    }

    pub fn escl_root(&self) -> &str {
        &self.escl_root
    }

    /// Host without scheme/port (IPv6 keeps brackets), for IPP on :631.
    pub fn host_name(&self) -> String {
        reqwest::Url::parse(&self.base)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| self.base.clone())
    }

    pub fn url(&self, path: &str) -> String {
        if path.starts_with("http://") || path.starts_with("https://") {
            path.to_string()
        } else {
            format!("{}{}", self.base, path)
        }
    }

    /// eSCL or LEDM, for the console.
    fn source(&self, path: &str) -> &'static str {
        let p = path.strip_prefix(&self.base).unwrap_or(path);
        if p.starts_with(&self.escl_root) { "escl" } else { "ledm" }
    }

    async fn exchange(&self, path: &str, rb: reqwest::RequestBuilder) -> Result<console::Reply> {
        console::exchange(self.source(path), None, rb, None).await
    }

    fn check(url: String, r: console::Reply) -> Result<console::Reply> {
        if r.status.is_success() {
            Ok(r)
        } else {
            let detail: String = String::from_utf8_lossy(&r.body).trim().chars().take(400).collect();
            if !detail.is_empty() {
                log_warn!("http", "{} {url}: {detail}", r.status.as_u16());
            }
            Err(Error::Status { status: r.status.as_u16(), url, detail })
        }
    }

    pub async fn get_text(&self, path: &str) -> Result<String> {
        // Status reads should fail fast; scans use get_raw with the long timeout.
        let url = self.url(path);
        let rb = self.http.get(&url).timeout(Duration::from_secs(12));
        let r = Self::check(url, self.exchange(path, rb).await?)?;
        Ok(String::from_utf8_lossy(&r.body).into_owned())
    }

    /// GET returning status and body without failing on non-2xx
    /// (eSCL uses 404/503 as flow control while a job runs).
    pub async fn get_raw(&self, path: &str) -> Result<(u16, Vec<u8>)> {
        let r = self.exchange(path, self.http.get(self.url(path))).await?;
        Ok((r.status.as_u16(), r.body.to_vec()))
    }

    pub async fn post_xml(&self, path: &str, body: String) -> Result<Created> {
        let url = self.url(path);
        let rb = self.http.post(&url).header("Content-Type", "text/xml").body(body);
        let r = Self::check(url, self.exchange(path, rb).await?)?;
        let location = r
            .headers
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        Ok(Created { location })
    }

    pub async fn put_xml(&self, path: &str, body: String) -> Result<()> {
        let url = self.url(path);
        let rb = self.http.put(&url).header("Content-Type", "text/xml").body(body);
        Self::check(url, self.exchange(path, rb).await?)?;
        Ok(())
    }

    pub async fn delete(&self, path: &str) -> Result<()> {
        let url = self.url(path);
        let rb = self.http.delete(&url);
        Self::check(url, self.exchange(path, rb).await?)?;
        Ok(())
    }
}
