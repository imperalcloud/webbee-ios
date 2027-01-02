// Webbee Mobile — Imperal Rooms, Conversations & Cloud Ecosystem Sync
// Proxies authenticated requests to the configured Imperal Gateway through `crate::gateway`
// (single token holder in `crate::keychain`, single pooled HTTP transport, zero direct bearer_auth).

mod chat;
mod conversations;
mod extensions;
mod files;
mod models;
mod orchestra;
mod projects;
mod sse;
mod voice;

#[cfg(test)]
mod tests;

pub(crate) use crate::gateway::b64_encode;

pub use chat::*;
pub use conversations::*;
pub use extensions::*;
pub use files::*;
pub use models::*;
pub use orchestra::*;
pub use projects::*;
pub use sse::*;
pub use voice::*;
