//! Session wire types.

mod branch;
mod commands;
mod config;
mod state;
mod stream;
mod transcript;
mod ui;

pub use branch::{SessionBranchPosition, SessionBranchRequest, SessionBranchResponse};
pub use commands::{
    InvalidSessionName, PromptDisposition, QueuedInputDisposition, SessionCommand,
    SessionCommandResponse, SessionName, SessionUiResponse, StreamingBehavior,
};
pub use config::{
    SessionConfig, SessionModelOption, SessionSkill, SessionSlashCommand, SessionSlashCommandSource,
};
pub use state::{SessionModelInfo, SessionQueueMode, SessionState, SessionThinkingLevel};
pub use stream::{SessionExtensionError, SessionSnapshot};
pub use transcript::{
    SessionEntries, SessionTranscript, SessionTranscriptMode, SessionTranscriptQuery,
};
pub use ui::{SessionUiState, SessionUiStatus, SessionUiWidget, SessionUiWidgetPlacement};
