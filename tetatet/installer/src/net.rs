// SPDX-License-Identifier: AGPL-3.0-or-later
//! HTTP GET over WinHTTP: system proxy, system certificate store, no TLS library of our own.

use crate::feed::Url;
use crate::ui::wide;
use std::ffi::c_void;
use std::fmt;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::GetLastError;
use windows_sys::Win32::Networking::WinHttp::*;

#[derive(Debug)]
pub enum NetError {
    /// A WinHTTP call failed with this Win32 error.
    Win32(&'static str, u32),
    Status(u32),
    TooLarge,
    Cancelled,
    Sink(std::io::Error),
}

impl fmt::Display for NetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            NetError::Win32(op, code) => write!(f, "{op} failed (error {code})"),
            NetError::Status(s) => write!(f, "HTTP status {s}"),
            NetError::TooLarge => write!(f, "response is larger than expected"),
            NetError::Cancelled => write!(f, "cancelled"),
            NetError::Sink(e) => write!(f, "write failed: {e}"),
        }
    }
}

/// Cancels from another thread: sets the flag and closes the request handle in flight, which
/// makes a blocking WinHTTP call on it (resolve, connect, send, receive, read) return at once.
pub struct Cancel {
    set: AtomicBool,
    /// The open request handle, or 0.
    request: Mutex<usize>,
}

impl Cancel {
    pub const fn new() -> Cancel {
        Cancel {
            set: AtomicBool::new(false),
            request: Mutex::new(0),
        }
    }

    pub fn is_set(&self) -> bool {
        self.set.load(Ordering::Acquire)
    }

    pub fn cancel(&self) {
        let mut req = self.slot();
        self.set.store(true, Ordering::Release);
        if *req != 0 {
            unsafe { WinHttpCloseHandle(*req as *mut c_void) };
            *req = 0;
        }
    }

    fn slot(&self) -> MutexGuard<'_, usize> {
        self.request.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A request handle registered with a `Cancel`. Whoever takes it out of the slot closes it.
/// After `cancel()` the worker can still pass the closed handle to one more call before it sees
/// the flag. That call fails, and no request opens after a cancel, so the value is not reused.
struct Request<'a> {
    h: *mut c_void,
    cancel: &'a Cancel,
}

impl<'a> Request<'a> {
    fn register(h: *mut c_void, cancel: &'a Cancel) -> Result<Request<'a>, NetError> {
        let mut slot = cancel.slot();
        if cancel.is_set() {
            unsafe { WinHttpCloseHandle(h) };
            return Err(NetError::Cancelled);
        }
        *slot = h as usize;
        Ok(Request { h, cancel })
    }

    /// Runs one WinHTTP call on the request; a failure after a cancel reports `Cancelled`.
    fn call(&self, op: &'static str, f: impl FnOnce(*mut c_void) -> i32) -> Result<(), NetError> {
        if self.cancel.is_set() {
            return Err(NetError::Cancelled);
        }
        let r = check(op, f(self.h));
        if self.cancel.is_set() {
            return Err(NetError::Cancelled);
        }
        r
    }
}

impl Drop for Request<'_> {
    fn drop(&mut self) {
        let mut slot = self.cancel.slot();
        if *slot == self.h as usize {
            unsafe { WinHttpCloseHandle(self.h) };
            *slot = 0;
        }
    }
}

struct Handle(*mut c_void);

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { WinHttpCloseHandle(self.0) };
        }
    }
}

fn check(op: &'static str, ok: i32) -> Result<(), NetError> {
    if ok == 0 {
        Err(NetError::Win32(op, unsafe { GetLastError() }))
    } else {
        Ok(())
    }
}

pub struct Session(Handle);

// The session handle is only used through WinHTTP, which is thread safe for sync handles.
unsafe impl Send for Session {}
unsafe impl Sync for Session {}

impl Session {
    pub fn new(user_agent: &str) -> Result<Session, NetError> {
        let ua = wide(user_agent);
        let h = unsafe {
            WinHttpOpen(
                ua.as_ptr(),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                null(),
                null(),
                0,
            )
        };
        if h.is_null() {
            return Err(NetError::Win32("WinHttpOpen", unsafe { GetLastError() }));
        }
        let s = Session(Handle(h));
        // Resolve, connect, send, receive. Receive covers each read, so a stalled body fails.
        check("WinHttpSetTimeouts", unsafe {
            WinHttpSetTimeouts(h, 30_000, 30_000, 30_000, 60_000)
        })?;
        // TLS 1.2 or 1.3 only; older Windows 10 builds reject the 1.3 flag, so fall back.
        let both = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
        if set_u32(h, WINHTTP_OPTION_SECURE_PROTOCOLS, both).is_err() {
            set_u32(
                h,
                WINHTTP_OPTION_SECURE_PROTOCOLS,
                WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2,
            )?;
        }
        // Never follow a redirect: every URL was checked before the request.
        set_u32(
            h,
            WINHTTP_OPTION_REDIRECT_POLICY,
            WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        )?;
        Ok(s)
    }

    /// GET a small file (a feed file). Fails above `max` bytes or when cancelled.
    pub fn get(&self, url: &Url, max: usize, cancel: &Cancel) -> Result<Vec<u8>, NetError> {
        let mut body = Vec::new();
        self.fetch(url, max as u64, cancel, |chunk| {
            body.extend_from_slice(chunk);
            Ok(())
        })?;
        Ok(body)
    }

    /// GET `url` and hand the body to `sink` chunk by chunk. Fails if the body passes `max`
    /// bytes or `cancel` is set. Returns the body length.
    pub fn fetch(
        &self,
        url: &Url,
        max: u64,
        cancel: &Cancel,
        mut sink: impl FnMut(&[u8]) -> std::io::Result<()>,
    ) -> Result<u64, NetError> {
        let host = wide(&url.host);
        let path = wide(&url.path);
        let verb = wide("GET");
        let conn = Handle(unsafe { WinHttpConnect((self.0).0, host.as_ptr(), url.port, 0) });
        if conn.0.is_null() {
            return Err(NetError::Win32("WinHttpConnect", unsafe { GetLastError() }));
        }
        let flags = if url.secure { WINHTTP_FLAG_SECURE } else { 0 };
        let req = unsafe {
            WinHttpOpenRequest(
                conn.0,
                verb.as_ptr(),
                path.as_ptr(),
                null(),
                null(),
                null(),
                flags,
            )
        };
        if req.is_null() {
            return Err(NetError::Win32("WinHttpOpenRequest", unsafe {
                GetLastError()
            }));
        }
        let req = Request::register(req, cancel)?;
        req.call("WinHttpSendRequest", |h| unsafe {
            WinHttpSendRequest(h, null(), 0, null(), 0, 0, 0)
        })?;
        req.call("WinHttpReceiveResponse", |h| unsafe {
            WinHttpReceiveResponse(h, null_mut())
        })?;

        let status = query_u32(req.h, WINHTTP_QUERY_STATUS_CODE).unwrap_or(0);
        let len = query_u32(req.h, WINHTTP_QUERY_CONTENT_LENGTH);
        if cancel.is_set() {
            return Err(NetError::Cancelled);
        }
        if status != 200 {
            return Err(NetError::Status(status));
        }
        if let Some(len) = len {
            if u64::from(len) > max {
                return Err(NetError::TooLarge);
            }
        }

        let mut buf = vec![0u8; 256 * 1024];
        let mut total: u64 = 0;
        loop {
            let mut read: u32 = 0;
            req.call("WinHttpReadData", |h| unsafe {
                WinHttpReadData(h, buf.as_mut_ptr().cast(), buf.len() as u32, &mut read)
            })?;
            if read == 0 {
                break;
            }
            total += u64::from(read);
            if total > max {
                return Err(NetError::TooLarge);
            }
            sink(&buf[..read as usize]).map_err(NetError::Sink)?;
        }
        Ok(total)
    }
}

fn set_u32(h: *mut c_void, option: u32, value: u32) -> Result<(), NetError> {
    check("WinHttpSetOption", unsafe {
        WinHttpSetOption(h, option, (&value as *const u32).cast(), 4)
    })
}

fn query_u32(req: *mut c_void, info: u32) -> Option<u32> {
    let mut value: u32 = 0;
    let mut len: u32 = 4;
    let ok = unsafe {
        WinHttpQueryHeaders(
            req,
            info | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut value as *mut u32).cast(),
            &mut len,
            null_mut(),
        )
    };
    (ok != 0).then_some(value)
}
