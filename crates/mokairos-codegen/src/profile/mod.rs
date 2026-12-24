//! 代码生成配置 `codegen/profile.toml` 解析、官方预设与校验

mod calls;
mod migrate;
pub mod presets;
pub mod schema;
pub mod validate;

pub use calls::encode_literal;
pub use presets::*;
pub use schema::*;
pub use validate::*;
