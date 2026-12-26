//! รอบทำงาน = กะต่อเนื่องของพนักงานคนเดียวกันบนเครื่องเดียวกัน ยอดทั้งรอบนับเป็นของวันที่รอบเริ่ม
//! คำนวณตอนอ่านรายงาน ไม่เก็บลงฐานข้อมูล · กติกาต้องตรงกับ server/src/rounds.js (ทดสอบด้วย shared/round-cases.json)

use std::collections::HashMap;

use chrono::{Duration, NaiveDate, NaiveDateTime};
use serde::Deserialize;
use serde_json::json;

const MAX_GAP_HOURS: i64 = 2;
const MAX_ROUND_HOURS: i64 = 16;
const BILL_WINDOW_HOURS: i64 = 24;

#[derive(Debug, Clone, Deserialize)]
pub struct RoundShift {
    pub id: String,
    pub shop_id: String,
    pub device_no: i64,
    pub staff: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
}

impl RoundShift {
    /// ยังเปิดอยู่ หรือเพิ่งปิดไม่เกินช่วงที่ยังนับต่อเป็นรอบเดิมได้
    pub fn in_progress(&self, now: &str) -> bool {
        self.closed_at.as_deref().is_none_or(|c| elapsed(c, now).is_some_and(|d| d <= Duration::hours(MAX_GAP_HOURS)))
    }
}

#[derive(Debug, Clone)]
pub struct RoundInfo {
    pub round_id: String,
    pub started_at: String,
}

impl RoundInfo {
    pub fn day(&self) -> &str {
        self.started_at.get(..10).unwrap_or(&self.started_at)
    }

    /// บิลที่ขายเวลานี้ยังนับเป็นยอดของรอบหรือไม่ (ต้องตรงกับ `BILL_IN_ROUND_SQL`)
    pub fn covers(&self, at: &str) -> bool {
        elapsed(&self.started_at, at).is_some_and(|d| d < Duration::hours(BILL_WINDOW_HOURS))
    }
}

/// เวลาในฐานข้อมูลเป็นเวลาท้องถิ่นของร้าน อ่านเพื่อหาผลต่างเท่านั้น
fn elapsed(from: &str, to: &str) -> Option<Duration> {
    let parse = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").ok();
    Some(parse(to)? - parse(from)?)
}

pub fn assign_rounds(shifts: &[RoundShift]) -> HashMap<String, RoundInfo> {
    let mut sorted: Vec<&RoundShift> = shifts.iter().collect();
    sorted.sort_by(|a, b| (&a.opened_at, &a.id).cmp(&(&b.opened_at, &b.id)));
    let mut last: HashMap<(&str, i64), (&RoundShift, RoundInfo)> = HashMap::new();
    let mut out = HashMap::with_capacity(sorted.len());
    for sh in sorted {
        let within = |from: &str, hours: i64| {
            elapsed(from, &sh.opened_at).is_some_and(|d| d <= Duration::hours(hours))
        };
        let device = (sh.shop_id.as_str(), sh.device_no);
        let joined = last.get(&device).and_then(|(prev, round)| {
            let same_staff = prev.staff.trim().to_lowercase() == sh.staff.trim().to_lowercase();
            let near = prev.closed_at.as_deref().is_some_and(|c| within(c, MAX_GAP_HOURS));
            (same_staff && near && within(&round.started_at, MAX_ROUND_HOURS)).then(|| round.clone())
        });
        let round = joined.unwrap_or_else(|| RoundInfo {
            round_id: sh.id.clone(),
            started_at: sh.opened_at.clone(),
        });
        out.insert(sh.id.clone(), round.clone());
        last.insert(device, (sh, round));
    }
    out
}

/// เอาเฉพาะรอบที่บิลในช่วง `from..=to` อาจสังกัด เผื่อหนึ่งวันสองข้างเพราะบิลหลังเที่ยงคืนอาจเป็นของรอบเมื่อวาน
pub fn round_map_json(rounds: &HashMap<String, RoundInfo>, from: Option<&str>, to: Option<&str>) -> String {
    let shift = |d: Option<&str>, n: i64| {
        let day = NaiveDate::parse_from_str(d?, "%Y-%m-%d").ok()?;
        Some((day + Duration::days(n)).to_string())
    };
    let (min, max) = (shift(from, -1), shift(to, 1));
    let list: Vec<_> = rounds
        .iter()
        .filter(|(_, r)| min.as_deref().is_none_or(|d| r.day() >= d) && max.as_deref().is_none_or(|d| r.day() <= d))
        .map(|(id, r)| json!({ "id": id, "r": r.round_id, "s": r.started_at }))
        .collect();
    serde_json::Value::Array(list).to_string()
}

/// ใช้กับ `sales s` โดย `?2` = `round_map_json()`
/// ต้องมีทั้ง CAST และ LIMIT -1 ไม่งั้น SQLite ไม่สร้าง index ให้ และไล่อ่านทุกกะซ้ำต่อหนึ่งบิล
pub const ROUND_JOIN_SQL: &str = "LEFT JOIN (
    SELECT CAST(json_extract(value,'$.id') AS TEXT) AS id, json_extract(value,'$.r') AS r, json_extract(value,'$.s') AS s FROM json_each(?2) LIMIT -1
  ) rm ON rm.id = s.shift_id";

pub const BILL_IN_ROUND_SQL: &str = "(rm.s IS NOT NULL AND s.created_at < datetime(rm.s, '+24 hours'))";

/// วันของบิล: บิลที่ขายเกิน 24 ชม. หลังรอบเริ่ม (ลืมปิดกะ) ใช้วันที่ของบิล ไม่งั้นยอดวันนี้จะไปอยู่วันเก่า
pub fn bill_day_sql() -> String {
    format!("CASE WHEN {BILL_IN_ROUND_SQL} THEN substr(rm.s,1,10) ELSE substr(s.created_at,1,10) END")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        shifts: Vec<RoundShift>,
        expected: HashMap<String, (String, String)>,
    }

    /// ชุดทดสอบเดียวกับ server/src/rounds.js เพื่อให้ยอดในแอปกับบนเว็บตรงกัน
    #[test]
    fn matches_the_shared_cases() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../shared/round-cases.json")).unwrap();
        assert!(cases.len() >= 13);
        for c in cases {
            let got: HashMap<_, _> = assign_rounds(&c.shifts)
                .into_iter()
                .map(|(id, r)| (id, (r.round_id.clone(), r.day().to_string())))
                .collect();
            assert_eq!(got, c.expected, "{}", c.name);
        }
    }
}
