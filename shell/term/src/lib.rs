//! Client side of herdr-core for the desktop shell. The Core owns the
//! terminals and the native programs in them; this crate only starts them,
//! carries bytes both ways, and lets go without ending anything.

mod bridge;
mod client;
mod types;
mod utf8;
mod wire;

pub use bridge::bridge;
pub use client::{Attachment, Client, Events, Input, Output};
pub use types::{
    AttachOptions, Close, Display, Error, Event, Result, RunSpec, StreamEvent, Terminal,
};
pub use utf8::Utf8Stream;
