use super::Observation;

pub const URL: &str = concat!(
    "https://www.federalreserve.gov/econres/notes/feds-notes/",
    "the-ai-buildout-and-the-economy-publicly-available-data-to-assess-ai",
    "s-impact-accessible-20260717.htm"
);
const SERIES: &str = "Private construction of data centers (monthly)";
const TABLE: &str = "Investment in U.S. Data Centers";
const PERIODS: [(&str, &str); 3] = [
    ("2024-01", "January 2024"),
    ("2025-01", "January 2025"),
    ("2025-02", "February 2025"),
];
pub const REPORTING_PERIODS: &[&str] = &[PERIODS[0].0, PERIODS[1].0, PERIODS[2].0];
pub const VINTAGE: &str = "Federal Reserve note published 2026-07-17";

// This probe reads plain text cells from one pinned accessible table. The other
// figure tables on the page also contain the same months.
pub(super) fn observations(html: &str) -> Result<Vec<Observation>, String> {
    observations_for(html, &PERIODS)
}

pub fn january_2025(html: &str) -> Result<String, String> {
    let mut rows = observations_for(html, &[PERIODS[1]])?;
    Ok(rows.remove(0).value)
}

fn observations_for(html: &str, periods: &[(&str, &str)]) -> Result<Vec<Observation>, String> {
    let (before, table) = html
        .split_once(&format!("\">{SERIES}</th>"))
        .ok_or("Fed construction column not found")?;
    let (unit_section, header) = before.rsplit_once("<table").ok_or("Fed table not found")?;
    let units = unit_section
        .rsplit_once("class=\"tableunit\">")
        .and_then(|(_, unit)| unit.split_once("</span>"))
        .map(|(unit, _)| unit.trim());
    if !header.contains(TABLE) || units != Some("Billions of nominal dollars") {
        return Err("unexpected Fed table title or units".into());
    }
    let header = header
        .rsplit_once("<thead>")
        .ok_or("Fed column header not found")?
        .1;
    if !header.contains(">Period</th>") {
        return Err("Fed period column not found".into());
    }
    // Each row begins with a Period heading, which is outside the data cells.
    let column = header.matches("<th ").count().saturating_sub(1);
    if column == 0 {
        return Err("unexpected Fed column position".into());
    }
    let (table, after) = table
        .split_once("</table>")
        .ok_or("Fed table did not end")?;
    if !after
        .split("</div>")
        .next()
        .unwrap_or_default()
        .contains("seasonally adjusted, annualized rates")
    {
        return Err("Fed seasonal adjustment note not found".into());
    }
    let body = table
        .split_once("<tbody>")
        .ok_or("Fed table body not found")?
        .1;

    periods
        .iter()
        .map(|&(period, label)| {
            let rows = body.split("</tr>");
            let mut matching = rows.filter_map(|row| {
                let (heading, data) = row.split_once("</th>")?;
                (heading.rsplit_once('>')?.1.trim() == label).then_some(data)
            });
            let data = matching
                .next()
                .ok_or_else(|| format!("Fed period {period} not found"))?;
            if matching.next().is_some() {
                return Err(format!("duplicate Fed period {period}"));
            }
            let value = data
                .split("<td")
                .nth(column)
                .and_then(|cell| cell.split_once('>'))
                .and_then(|(_, cell)| cell.split_once("</td>"))
                .map(|(value, _)| value.trim())
                .ok_or_else(|| format!("Fed observation for {period} not found"))?;
            let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
            if whole.is_empty()
                || !whole
                    .bytes()
                    .chain(fraction.bytes())
                    .all(|byte| byte.is_ascii_digit())
            {
                return Err(format!("invalid Fed decimal for {period}"));
            }
            Ok(Observation {
                period: period.into(),
                value: value.into(),
                unit: dcx_oracle::BILLIONS_USD_SAAR,
            })
        })
        .collect()
}
