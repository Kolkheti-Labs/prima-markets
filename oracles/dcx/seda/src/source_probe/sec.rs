use serde::Deserialize;

const DEFAULT_PROJECT: &str = "Prima Markets DCX Research";
const DEFAULT_CONTACT: &str = "https://github.com/Kolkheti-Labs/prima-markets/issues";

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Identity {
    project: Option<String>,
    contact: Option<String>,
}

impl Identity {
    pub fn user_agent(&self) -> Result<String, String> {
        let project = self.project.as_deref().unwrap_or(DEFAULT_PROJECT);
        let contact = self.contact.as_deref().unwrap_or(DEFAULT_CONTACT);
        for field in [project, contact] {
            if field.trim().is_empty()
                || field.len() > 160
                || !field
                    .bytes()
                    .all(|byte| byte.is_ascii_graphic() || byte == b' ')
            {
                return Err("invalid SEC project identification or public contact".into());
            }
        }
        Ok(format!("{project} ({contact})"))
    }
}

pub fn denial_title(body: &[u8]) -> Option<&str> {
    let html = std::str::from_utf8(body).ok()?;
    let (_, rest) = html.split_once("<title>")?;
    let (title, _) = rest.split_once("</title>")?;
    Some(title.trim())
}
