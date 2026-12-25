//! The system-wide keys: Ctrl+C+C with a low-level keyboard hook, Ctrl+Alt+C as an ordinary hotkey.
//! Only the timing of C under Ctrl is looked at; nothing is stored and every key is passed on.

const WINDOW_MS: u32 = 500;
const C: u32 = 0x43;
const CTRL_KEYS: [u32; 3] = [0x11, 0xA2, 0xA3];

#[derive(Default)]
struct DoubleCopy {
    last: Option<u32>,
    held: bool,
}

impl DoubleCopy {
    /// `ctrl_only`: Ctrl is down and Shift, Alt and Win are not. `time` is in milliseconds and may wrap.
    fn on_key(&mut self, vk: u32, down: bool, ctrl_only: bool, time: u32) -> bool {
        if vk != C {
            // Another key pressed, or Ctrl let go: start over. Some programs send a Ctrl+C of their own right after the user's.
            if down != CTRL_KEYS.contains(&vk) {
                self.last = None;
            }
            return false;
        }
        // Holding C repeats key-down without a key-up; that is still one press.
        let repeat = down && self.held;
        self.held = down;
        if !down || repeat {
            return false;
        }
        let hit = ctrl_only && self.last.is_some_and(|t| time.wrapping_sub(t) <= WINDOW_MS);
        self.last = (ctrl_only && !hit).then_some(time);
        hit
    }
}

pub enum Key {
    DoubleCopy,
    Snip,
    /// Another program already owns Ctrl+Alt+C.
    SnipTaken,
}

#[cfg(windows)]
pub use hook::listen;

#[cfg(windows)]
mod hook {
    use super::{DoubleCopy, Key, C};
    use std::{cell::RefCell, sync::mpsc};
    use windows::Win32::{
        Foundation::{LPARAM, LRESULT, WPARAM},
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
            },
            WindowsAndMessaging::{
                CallNextHookEx, GetMessageW, SetWindowsHookExW, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL,
                WM_HOTKEY, WM_KEYDOWN, WM_SYSKEYDOWN,
            },
        },
    };

    thread_local! {
        static STATE: RefCell<Option<(DoubleCopy, mpsc::Sender<Key>)>> = const { RefCell::new(None) };
    }

    fn is_down(key: VIRTUAL_KEY) -> bool {
        unsafe { GetAsyncKeyState(key.0 as i32) < 0 }
    }

    unsafe extern "system" fn on_event(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let key = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let ctrl_only = is_down(VK_CONTROL) && ![VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN].into_iter().any(is_down);
            STATE.with_borrow_mut(|state| {
                if let Some((detector, tx)) = state {
                    if detector.on_key(key.vkCode, down, ctrl_only, key.time) {
                        let _ = tx.send(Key::DoubleCopy);
                    }
                }
            });
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    /// Calls `on_key` on its own thread, so slow work there never delays the user's typing.
    pub fn listen(on_key: impl Fn(Key) + Send + 'static) {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || rx.iter().for_each(on_key));
        std::thread::spawn(move || unsafe {
            if RegisterHotKey(None, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, C).is_err() {
                let _ = tx.send(Key::SnipTaken);
            }
            STATE.set(Some((DoubleCopy::default(), tx.clone())));
            if let Err(error) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_event), None, 0) {
                eprintln!("keyboard hook failed: {error}");
                return;
            }
            // The hook is only called while its thread pumps messages.
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                if msg.message == WM_HOTKEY {
                    let _ = tx.send(Key::Snip);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(events: &[(u32, bool, bool, u32)]) -> usize {
        let mut d = DoubleCopy::default();
        events.iter().filter(|(vk, down, ctrl, t)| d.on_key(*vk, *down, *ctrl, *t)).count()
    }

    #[test]
    fn double_copy() {
        let tap = |t, ctrl| [(C, true, ctrl, t), (C, false, ctrl, t + 30)];
        assert_eq!(run(&[tap(0, true), tap(200, true)].concat()), 1, "Ctrl held, C twice");
        assert_eq!(run(&[tap(0, true), tap(700, true)].concat()), 0, "too slow");
        assert_eq!(run(&[tap(0, false), tap(200, false)].concat()), 0, "typing cc");
        assert_eq!(run(&[tap(0, true), tap(200, false)].concat()), 0, "Ctrl let go");
        assert_eq!(run(&[tap(0, true), tap(150, true), tap(300, true)].concat()), 1, "triple tap");
        assert_eq!(run(&[(C, true, true, 0), (C, true, true, 250), (C, true, true, 280)]), 0, "holding C");
        assert_eq!(run(&[tap(0, true).to_vec(), vec![(0x56, true, true, 100)], tap(200, true).to_vec()].concat()), 0, "V between");
        assert_eq!(run(&[tap(0, true).to_vec(), vec![(0xA2, true, true, 100)], tap(200, true).to_vec()].concat()), 1, "Ctrl repeating");
        let again = vec![(0xA2, false, false, 100), (0xA3, true, true, 110)];
        assert_eq!(run(&[tap(0, true).to_vec(), again, tap(110, true).to_vec()].concat()), 0, "Ctrl let go and pressed again");
        assert_eq!(run(&[tap(u32::MAX - 100, true)[0], (C, false, true, 0), tap(50, true)[0]]), 1, "clock wraps");
    }
}
