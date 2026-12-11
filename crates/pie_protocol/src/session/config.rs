//! Session runtime configuration payloads.

use serde::{Deserialize, Serialize};

use super::state::{SessionModelInfo, SessionThinkingLevel};

/// One selectable model with the reasoning levels it supports.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionModelOption {
    /// Public model identity.
    pub model: SessionModelInfo,
    /// Reasoning levels this model accepts.
    pub thinking_levels: Vec<SessionThinkingLevel>,
}

/// One skill available to the runtime.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionSkill {
    /// Human-readable description.
    pub description: String,
    /// Skill name.
    pub name: String,
}

/// Kind of one invocable slash command.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionSlashCommandSource {
    /// Provided by an extension.
    Extension,
    /// A prompt template.
    Prompt,
    /// A skill.
    Skill,
}

/// One invocable slash command.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionSlashCommand {
    /// Command description, when the SDK reports one.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    /// Invocation name.
    pub name: String,
    /// Where the command comes from.
    pub source: SessionSlashCommandSource,
}

/// Everything the attached runtime offers to a client.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionConfig {
    /// Selectable models.
    pub models: Vec<SessionModelOption>,
    /// Skills available to the runtime.
    pub skills: Vec<SessionSkill>,
    /// Invocable slash commands.
    pub slash_commands: Vec<SessionSlashCommand>,
}
