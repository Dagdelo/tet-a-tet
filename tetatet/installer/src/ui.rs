// SPDX-License-Identifier: AGPL-3.0-or-later
//! Win32 TaskDialogs: download progress with Cancel, and the error dialog with Retry and a link
//! to the download page.

use crate::net::Cancel;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use windows_sys::core::HRESULT;
use windows_sys::Win32::Foundation::{HWND, LPARAM, S_OK, WPARAM};
use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;
use windows_sys::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows_sys::Win32::UI::Controls::*;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageW, IDCANCEL, SW_SHOWNORMAL};

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub struct Text {
    pub title: &'static str,
    pub connecting: &'static str,
    pub verifying: &'static str,
    pub downloading: &'static str,
    pub of: &'static str,
    /// Decimal separator in sizes.
    pub decimal: char,
    pub failed: &'static str,
    pub retry: &'static str,
    pub open_page: &'static str,
    pub details: &'static str,
    pub open_failed: &'static str,
    pub err_network: &'static str,
    pub err_missing: &'static str,
    pub err_verify: &'static str,
    pub err_disk: &'static str,
    pub err_launch: &'static str,
}

const PT: Text = Text {
    title: "Instalador do tetatet",
    connecting: "Procurando a versão mais recente...",
    verifying: "Verificando o download...",
    downloading: "Baixando o tetatet",
    of: "de",
    decimal: ',',
    failed: "Não foi possível instalar o tetatet.",
    retry: "Tentar de novo",
    open_page: "Abrir a página de download\nBaixe o instalador completo em tetatet.app.br",
    details: "Detalhes",
    open_failed: "Não foi possível abrir o navegador. Abra este endereço:",
    err_network:
        "Não foi possível baixar o instalador. Verifique a conexão com a internet e tente de novo.",
    err_missing: "O instalador não está disponível agora. Tente de novo mais tarde.",
    err_verify:
        "O download não passou na verificação de segurança e foi descartado. Nada foi instalado.",
    err_disk: "Não foi possível salvar o instalador na pasta temporária.",
    err_launch: "Não foi possível abrir o instalador baixado.",
};

const EN: Text = Text {
    title: "tetatet installer",
    connecting: "Looking for the latest version...",
    verifying: "Checking the download...",
    downloading: "Downloading tetatet",
    of: "of",
    decimal: '.',
    failed: "tetatet could not be installed.",
    retry: "Try again",
    open_page: "Open the download page\nGet the full installer from tetatet.app.br",
    details: "Details",
    open_failed: "The browser could not be opened. Go to this address:",
    err_network:
        "The installer could not be downloaded. Check your internet connection and try again.",
    err_missing: "The installer is not available right now. Try again later.",
    err_verify: "The download failed the security check and was discarded. Nothing was installed.",
    err_disk: "The installer could not be saved to the temporary folder.",
    err_launch: "The downloaded installer could not be started.",
};

pub fn text() -> &'static Text {
    // LANG_PORTUGUESE is 0x16 in the primary language bits.
    if unsafe { GetUserDefaultUILanguage() } & 0x3ff == 0x16 {
        &PT
    } else {
        &EN
    }
}

/// Shared between the worker thread and the progress dialog.
pub struct Progress {
    pub phase: AtomicU8,
    pub done: AtomicU64,
    pub total: AtomicU64,
    pub finished: AtomicBool,
    pub cancel: Cancel,
}

pub const PHASE_FEED: u8 = 0;
pub const PHASE_DOWNLOAD: u8 = 1;
pub const PHASE_VERIFY: u8 = 2;

impl Progress {
    pub fn new() -> Progress {
        Progress {
            phase: AtomicU8::new(PHASE_FEED),
            done: AtomicU64::new(0),
            total: AtomicU64::new(0),
            finished: AtomicBool::new(false),
            cancel: Cancel::new(),
        }
    }
}

struct DialogState<'a> {
    progress: &'a Progress,
    text: &'static Text,
    shown_phase: u8,
    shown_content: String,
    closing: bool,
}

fn mb(bytes: u64, decimal: char) -> String {
    let tenths = (bytes + 50_000) / 100_000;
    format!("{}{decimal}{}", tenths / 10, tenths % 10)
}

fn content_for(text: &Text, progress: &Progress, phase: u8, done: u64) -> String {
    match phase {
        PHASE_FEED => text.connecting.into(),
        PHASE_VERIFY => text.verifying.into(),
        _ => {
            let total = progress.total.load(Ordering::Relaxed);
            format!(
                "{}: {} {} {} MB",
                text.downloading,
                mb(done, text.decimal),
                text.of,
                mb(total, text.decimal)
            )
        }
    }
}

unsafe extern "system" fn progress_cb(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    _lparam: LPARAM,
    data: isize,
) -> HRESULT {
    let state = &mut *(data as *mut DialogState<'_>);
    let send = |m: i32, w: usize, l: isize| SendMessageW(hwnd, m as u32, w, l);
    match msg as i32 {
        TDN_CREATED => {
            send(TDM_SET_PROGRESS_BAR_MARQUEE, 1, 30);
        }
        TDN_TIMER => {
            if state.progress.finished.load(Ordering::Acquire) {
                if !state.closing {
                    state.closing = true;
                    send(TDM_CLICK_BUTTON, IDCANCEL as usize, 0);
                }
                return S_OK;
            }
            let phase = state.progress.phase.load(Ordering::Relaxed);
            let done = state.progress.done.load(Ordering::Relaxed);
            let content = content_for(state.text, state.progress, phase, done);
            if phase != state.shown_phase {
                if phase == PHASE_DOWNLOAD {
                    send(TDM_SET_PROGRESS_BAR_MARQUEE, 0, 0);
                    send(TDM_SET_MARQUEE_PROGRESS_BAR, 0, 0);
                    send(TDM_SET_PROGRESS_BAR_RANGE, 0, (1000isize) << 16);
                } else {
                    send(TDM_SET_MARQUEE_PROGRESS_BAR, 1, 0);
                    send(TDM_SET_PROGRESS_BAR_MARQUEE, 1, 30);
                }
                // SET lays the dialog out again, so size it for the longest line of the phase
                // ("371.2 of 371.2 MB"). UPDATE below changes the text without a new layout.
                let total = state.progress.total.load(Ordering::Relaxed);
                let widest = wide(&content_for(state.text, state.progress, phase, total));
                send(
                    TDM_SET_ELEMENT_TEXT,
                    TDE_CONTENT as usize,
                    widest.as_ptr() as isize,
                );
                state.shown_phase = phase;
                state.shown_content.clear();
            }
            if phase == PHASE_DOWNLOAD {
                let total = state.progress.total.load(Ordering::Relaxed).max(1);
                send(
                    TDM_SET_PROGRESS_BAR_POS,
                    (done.min(total) * 1000 / total) as usize,
                    0,
                );
            }
            if content != state.shown_content {
                let w = wide(&content);
                send(
                    TDM_UPDATE_ELEMENT_TEXT,
                    TDE_CONTENT as usize,
                    w.as_ptr() as isize,
                );
                state.shown_content = content;
            }
        }
        TDN_BUTTON_CLICKED => {
            if wparam as i32 == IDCANCEL && !state.closing {
                state.progress.cancel.cancel();
            }
            return S_OK;
        }
        _ => {}
    }
    S_OK
}

/// Shows the progress dialog until the worker sets `finished` or the user cancels.
/// Returns true if the user cancelled.
pub fn run_progress(progress: &Progress) -> bool {
    let text = text();
    let first = content_for(text, progress, PHASE_FEED, 0);
    let content = wide(&first);
    let mut state = DialogState {
        progress,
        text,
        shown_phase: PHASE_FEED,
        shown_content: first,
        closing: false,
    };
    let title = wide(text.title);
    let main = wide(text.title);
    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: null_mut(),
        hInstance: null_mut(),
        dwFlags: TDF_SHOW_MARQUEE_PROGRESS_BAR | TDF_CALLBACK_TIMER | TDF_ALLOW_DIALOG_CANCELLATION,
        dwCommonButtons: TDCBF_CANCEL_BUTTON,
        pszWindowTitle: title.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: std::ptr::null(),
        },
        pszMainInstruction: main.as_ptr(),
        pszContent: content.as_ptr(),
        cButtons: 0,
        pButtons: std::ptr::null(),
        nDefaultButton: 0,
        cRadioButtons: 0,
        pRadioButtons: std::ptr::null(),
        nDefaultRadioButton: 0,
        pszVerificationText: std::ptr::null(),
        pszExpandedInformation: std::ptr::null(),
        pszExpandedControlText: std::ptr::null(),
        pszCollapsedControlText: std::ptr::null(),
        Anonymous2: TASKDIALOGCONFIG_1 {
            pszFooterIcon: std::ptr::null(),
        },
        pszFooter: std::ptr::null(),
        pfCallback: Some(progress_cb),
        lpCallbackData: &mut state as *mut DialogState<'_> as isize,
        cxWidth: 0,
    };
    let mut button = 0;
    let hr = unsafe { TaskDialogIndirect(&config, &mut button, null_mut(), null_mut()) };
    if hr < 0 {
        // No dialog (should not happen with the manifest); keep going without one.
        while !progress.finished.load(Ordering::Acquire) {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        return false;
    }
    !state.closing
}

pub enum ErrorChoice {
    Retry,
    OpenPage,
    Close,
}

const BTN_RETRY: i32 = 100;
const BTN_PAGE: i32 = 101;

/// The error dialog: what went wrong, the technical detail folded away, Retry, the download
/// page, or Close.
pub fn show_error(message: &str, detail: &str) -> ErrorChoice {
    let text = text();
    let title = wide(text.title);
    let main = wide(text.failed);
    let content = wide(message);
    let detail = wide(detail);
    let details = wide(text.details);
    let retry = wide(text.retry);
    let page = wide(text.open_page);
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: BTN_RETRY,
            pszButtonText: retry.as_ptr(),
        },
        TASKDIALOG_BUTTON {
            nButtonID: BTN_PAGE,
            pszButtonText: page.as_ptr(),
        },
    ];
    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: null_mut(),
        hInstance: null_mut(),
        dwFlags: TDF_USE_COMMAND_LINKS | TDF_ALLOW_DIALOG_CANCELLATION,
        dwCommonButtons: TDCBF_CLOSE_BUTTON,
        pszWindowTitle: title.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_ERROR_ICON,
        },
        pszMainInstruction: main.as_ptr(),
        pszContent: content.as_ptr(),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: BTN_RETRY,
        cRadioButtons: 0,
        pRadioButtons: std::ptr::null(),
        nDefaultRadioButton: 0,
        pszVerificationText: std::ptr::null(),
        pszExpandedInformation: detail.as_ptr(),
        pszExpandedControlText: details.as_ptr(),
        pszCollapsedControlText: details.as_ptr(),
        Anonymous2: TASKDIALOGCONFIG_1 {
            pszFooterIcon: std::ptr::null(),
        },
        pszFooter: std::ptr::null(),
        pfCallback: None,
        lpCallbackData: 0,
        cxWidth: 0,
    };
    let mut button = 0;
    let hr = unsafe { TaskDialogIndirect(&config, &mut button, null_mut(), null_mut()) };
    if hr < 0 {
        return ErrorChoice::Close;
    }
    match button {
        BTN_RETRY => ErrorChoice::Retry,
        BTN_PAGE => ErrorChoice::OpenPage,
        _ => ErrorChoice::Close,
    }
}

/// Opens `url` in the browser. If that fails, shows the address instead (Ctrl+C in a task
/// dialog copies its text).
pub fn open_url(url: &str) {
    let verb = wide("open");
    let target = wide(url);
    let opened = unsafe {
        // ShellExecute can hand the URL to a COM-based handler, so COM must be up on this thread.
        let com = CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        );
        let r = ShellExecuteW(
            null_mut(),
            verb.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        );
        if com >= 0 {
            CoUninitialize();
        }
        r as isize > 32
    };
    if !opened {
        let text = text();
        let title = wide(text.title);
        let main = wide(text.open_failed);
        unsafe {
            TaskDialog(
                null_mut(),
                null_mut(),
                title.as_ptr(),
                main.as_ptr(),
                target.as_ptr(),
                TDCBF_CLOSE_BUTTON,
                std::ptr::null(),
                null_mut(),
            );
        }
    }
}
