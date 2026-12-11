//! Extension-owned UI state payloads.

use serde::{Deserialize, Serialize};

/// One extension status line set through `ctx.ui.setStatus`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionUiStatus {
    /// Status slot key.
    pub key: String,
    /// Status text.
    pub text: String,
}

/// Where an extension widget renders.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionUiWidgetPlacement {
    /// Above the editor.
    AboveEditor,
    /// Below the editor.
    BelowEditor,
}

/// One extension widget set through `ctx.ui.setWidget`; lines render verbatim.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionUiWidget {
    /// Widget slot key.
    pub key: String,
    /// Lines to render.
    pub lines: Vec<String>,
    /// Where the widget renders.
    pub placement: SessionUiWidgetPlacement,
}

/// Extension-owned chrome that stays with the session across reconnects.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionUiState {
    /// Status lines.
    pub statuses: Vec<SessionUiStatus>,
    /// Window title, or `null` when an extension set none.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub title: Option<String>,
    /// Extension widgets.
    pub widgets: Vec<SessionUiWidget>,
}
