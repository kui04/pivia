use gpui::{App, QuitMode};

fn main() {
    gpui_platform::application()
        .with_quit_mode(QuitMode::LastWindowClosed)
        .run(|_cx: &mut App| {});
}
