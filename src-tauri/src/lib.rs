//! Guía IPTV: backend. Descarga la lista M3U y la guía XMLTV, las cruza,
//! responde búsquedas y sirve el vídeo al webview (directo o vía ffmpeg -> HLS local).

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use unicode_normalization::UnicodeNormalization;

// ---------- modelos ----------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub m3u_url: String,
    #[serde(default)]
    pub epg_url: String,
    #[serde(default = "default_refresh")]
    pub refresh_minutes: u64,
    #[serde(default = "default_ua")]
    pub user_agent: String,
    #[serde(default)]
    pub tmdb_key: String,
    /// OpenSubtitles.com (opcional): clave de API y cuenta para descargar subtítulos (prefiere español latino)
    #[serde(default)]
    pub os_key: String,
    #[serde(default)]
    pub os_user: String,
    #[serde(default)]
    pub os_pass: String,
    /// SubDL (opcional): clave de API gratuita, respaldo de subtítulos en español
    #[serde(default)]
    pub subdl_key: String,
    /// Pluto TV: catálogo gratuito (con anuncios, sin DRM) que se suma a las películas y series del proveedor
    #[serde(default = "default_true")]
    pub pluto: bool,
}
fn default_refresh() -> u64 {
    180
}
fn default_true() -> bool {
    true
}
fn default_ua() -> String {
    "TiviMate/4.7.0".to_string()
}
impl Default for Config {
    fn default() -> Self {
        Self { m3u_url: String::new(), epg_url: String::new(), refresh_minutes: 180, user_agent: default_ua(), tmdb_key: String::new(), os_key: String::new(), os_user: String::new(), os_pass: String::new(), subdl_key: String::new(), pluto: true }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub key: usize,
    pub tvg_id: String,
    pub tvg_name: String,
    pub name: String,
    pub logo: String,
    pub group: String,
    pub url: String,
    pub epg_id: Option<String>,
    pub kind: String, // "live" | "movie" | "series"
    pub country: String,
    pub sport: String,
    pub network: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Programme {
    pub start: i64,
    pub stop: i64,
    pub title: String,
    pub subtitle: String,
    pub desc: String,
    pub category: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelView {
    pub key: usize,
    pub name: String,
    pub group: String,
    pub logo: String,
    pub url: String,
    pub has_epg: bool,
    pub sport: String,
    pub now: Option<Programme>,
    pub next: Option<Programme>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelDetail {
    #[serde(flatten)]
    pub view: ChannelView,
    pub schedule: Vec<Programme>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaterItem {
    pub channel: ChannelView,
    pub programme: Programme,
    pub live: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCount {
    pub name: String,
    pub count: usize,
    #[serde(default)]
    pub icon: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub config: Config,
    pub channels: usize,
    pub vod: usize,
    pub epg_channels: usize,
    pub linked: usize,
    pub last_update: Option<String>,
    pub error: Option<String>,
    pub loading: bool,
    pub ffmpeg: Option<String>,
    pub players: Vec<String>,
    pub port: u16,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfo {
    pub url: String,
    pub mode: String, // "direct" | "ffmpeg"
    /// pistas detectadas con ffprobe (VOD): cuántos audios y subtítulos de texto ofrece la lista HLS
    pub audios: usize,
    pub subs: usize,
    /// modo directo: subtítulos externos para añadir como <track>
    #[serde(default)]
    pub ext_subs: Vec<ExtSubUrl>,
    /// por qué no hay subtítulos externos (sin configurar, error del servicio…), para mostrarlo
    #[serde(default)]
    pub note: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtSubUrl { pub label: String, pub lang: String, pub url: String }

#[derive(Default)]
struct Store {
    channels: Vec<Channel>,
    programmes: HashMap<String, Vec<Programme>>,
    last_update: Option<String>,
    error: Option<String>,
    linked: usize,
}

pub struct AppState {
    store: Mutex<Store>,
    config: Mutex<Config>,
    loading: AtomicBool,
    /// ffmpeg por ranura: 0 = reproductor principal, 1 = segundo canal (multivista)
    players: Mutex<HashMap<u8, Child>>,
    hls_dir: PathBuf,
    port: u16,
    config_path: PathBuf,
    api_cache: Mutex<HashMap<String, (std::time::Instant, serde_json::Value)>>,
    favs: Mutex<Vec<FavList>>,
    favs_path: PathBuf,
    /// historial de reproducción (seguir viendo, canales más vistos)
    history: Mutex<Vec<HistItem>>,
    history_path: PathBuf,
    server_ua: std::sync::Arc<Mutex<String>>,
    /// fechas de estreno por título ("movie:ID" / "series:ID" → "YYYY-MM-DD", "" si el proveedor no la tiene)
    vod_meta: Mutex<HashMap<String, String>>,
    vod_meta_path: PathBuf,
    meta_running: AtomicBool,
    meta_progress: Mutex<(usize, usize)>,
    meta_queue: Mutex<Vec<(String, Vec<String>)>>,
    /// resultado de ffprobe por URL (VOD): cambiar de versión/idioma no vuelve a sondear
    probe_cache: Mutex<HashMap<String, Probe>>,
    /// sesión de Pluto TV (token y parámetros del stitcher), se renueva cada hora
    pluto: Mutex<Option<PlutoSession>>,
    /// "Seguir viendo" leído de las ventanas de Netflix / Disney+ (clave: netflix | disney)
    platforms: Mutex<HashMap<String, Vec<PlatItem>>>,
    platforms_path: PathBuf,
    /// webview de plataforma visible dentro de la ventana principal y alto de la cabecera que deja libre (px lógicos)
    platform_shown: Mutex<Option<(String, f64)>>,
    /// recordatorios de programas futuros ("Recordar"), con aviso 5 min antes
    reminders: Mutex<Vec<Reminder>>,
    reminders_path: PathBuf,
}

// ---------- utilidades ----------

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn iso_now() -> String {
    // ISO 8601 sencillo en UTC, sin dependencias
    let secs = now_ms() / 1000;
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// "20261127200000 +0000" -> milisegundos epoch
fn parse_xmltv_time(s: &str) -> Option<i64> {
    let s = s.trim();
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.len() < 8 {
        return None;
    }
    let num = |a: usize, b: usize, def: i64| -> i64 {
        digits.get(a..b).and_then(|x| x.parse().ok()).unwrap_or(def)
    };
    let (y, mo, d) = (num(0, 4, 1970), num(4, 6, 1), num(6, 8, 1));
    let (h, mi, se) = (num(8, 10, 0), num(10, 12, 0), num(12, 14, 0));
    let rest = s[digits.len()..].trim();
    let mut off_min = 0i64;
    if rest.len() >= 5 && rest.is_ascii() {
        let sign = if rest.starts_with('-') { -1 } else { 1 };
        let hh: i64 = rest[1..3].parse().unwrap_or(0);
        let mm: i64 = rest[3..5].parse().unwrap_or(0);
        off_min = sign * (hh * 60 + mm);
    }
    let secs = days_from_civil(y, mo, d) * 86400 + h * 3600 + mi * 60 + se - off_min * 60;
    Some(secs * 1000)
}

/// minúsculas y sin tildes: "Fútbol" -> "futbol"
fn fold(s: &str) -> String {
    s.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect::<String>().to_lowercase()
}

/// nombre normalizado para cruzar canal con EPG: "ESPN HD" == "espn"
fn norm_name(s: &str) -> String {
    const DROP: [&str; 11] = ["hd", "fhd", "uhd", "4k", "sd", "hevc", "h265", "h.265", "raw", "vip", "fullhd"];
    fold(s)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty() && !DROP.contains(t))
        .collect::<Vec<_>>()
        .join("")
}

fn contains_any(q: &str, fields: &[&str]) -> bool {
    fields.iter().any(|f| !f.is_empty() && fold(f).contains(q))
}

/// Alias de equipos y competiciones: buscar "psg" también encuentra "Paris Saint-Germain" o "Paris SG".
/// Todo en minúsculas y sin tildes (se compara tras `fold`).
const ALIASES: &[&[&str]] = &[
    &["psg", "paris saint-germain", "paris saint germain", "paris sg", "paris s.g.", "paris-sg", "paris saint-germain fc"],
    &["barcelona", "barca", "fc barcelona", "fcb"],
    &["real madrid", "r. madrid", "r madrid", "madrid cf"],
    &["atletico", "atleti", "atletico de madrid", "atletico madrid", "atl. madrid", "atl madrid"],
    &["athletic", "athletic club", "athletic bilbao", "ath. bilbao"],
    &["betis", "real betis"],
    &["sevilla", "sevilla fc"],
    &["real sociedad", "r. sociedad", "r sociedad"],
    &["manchester united", "man utd", "man united", "manchester utd", "man. utd", "man u"],
    &["manchester city", "man city", "man. city"],
    &["tottenham", "spurs", "tottenham hotspur"],
    &["newcastle", "newcastle united", "newcastle utd"],
    &["inter", "internazionale", "inter milan", "inter de milan", "inter milano"],
    &["milan", "ac milan", "a.c. milan"],
    &["juventus", "juve"],
    &["napoli", "napoles", "ssc napoli"],
    &["bayern", "bayern munich", "bayern munchen", "fc bayern", "bayern de munich"],
    &["dortmund", "borussia dortmund", "bvb", "b. dortmund"],
    &["leverkusen", "bayer leverkusen", "bayer 04"],
    &["marsella", "marseille", "olympique de marsella", "olympique marseille", "om"],
    &["lyon", "olympique lyonnais", "olympique de lyon", "ol"],
    &["monaco", "as monaco", "as monaco fc"],
    &["benfica", "sl benfica", "s.l. benfica"],
    &["porto", "fc porto", "f.c. porto"],
    &["sporting", "sporting cp", "sporting de lisboa", "sporting lisboa", "sporting clube de portugal"],
    &["ajax", "afc ajax"],
    &["psv", "psv eindhoven"],
    &["boca", "boca juniors"],
    &["river", "river plate"],
    &["america", "club america"],
    &["chivas", "guadalajara", "cd guadalajara"],
    &["lakers", "los angeles lakers", "la lakers"],
    &["warriors", "golden state", "golden state warriors"],
    &["celtics", "boston celtics"],
    &["knicks", "new york knicks", "ny knicks"],
    &["champions", "champions league", "liga de campeones", "ucl", "uefa champions league"],
    &["europa league", "uefa europa league", "liga europa"],
    &["premier", "premier league", "liga inglesa"],
    &["laliga", "la liga", "liga espanola", "liga ea sports", "primera division"],
    &["serie a", "calcio", "liga italiana"],
    &["bundesliga", "liga alemana"],
    &["ligue 1", "ligue1", "liga francesa", "ligue 1 mcdonald's"],
    &["eredivisie", "liga holandesa"],
    &["liga portuguesa", "liga portugal", "primeira liga"],
    &["libertadores", "copa libertadores", "conmebol libertadores"],
    &["f1", "formula 1", "formula uno", "formula one", "gran premio", "grand prix", "gp de"],
    &["motogp", "moto gp", "gran premio de motociclismo"],
    &["nba", "basketball", "baloncesto", "basquet", "basket"],
    &["nfl", "futbol americano", "american football"],
    &["ufc", "mma", "artes marciales mixtas"],
    &["tenis", "tennis", "atp", "wta"],
];

/// Variantes de una consulta: la consulta misma y, si es (o contiene) un alias, el resto de su grupo.
fn expand_query(q: &str) -> Vec<String> {
    let q = fold(q.trim());
    let mut out = vec![q.clone()];
    if q.is_empty() { return out; }
    let words: Vec<&str> = q.split_whitespace().collect();
    for group in ALIASES {
        let hit = group.iter().any(|a| {
            let a = *a;
            if q == a { return true; }
            // alias de una palabra: que aparezca como palabra entera ("psg lorient"); de varias: como subcadena
            if a.contains(' ') || a.len() > 4 { q.contains(a) } else { words.iter().any(|w| *w == a) }
        });
        if hit {
            for a in group.iter() {
                // sustituye el alias encontrado por cada variante del grupo ("psg lorient" → "paris sg lorient")
                let mut variants: Vec<String> = Vec::new();
                for b in group.iter() { if q.contains(b) { variants.push(q.replace(b, a)); } }
                if variants.is_empty() { variants.push((*a).to_string()); }
                for v in variants { if !out.contains(&v) { out.push(v); } }
            }
        }
    }
    out
}

fn contains_any_q(qs: &[String], fields: &[&str]) -> bool {
    fields.iter().any(|f| { if f.is_empty() { return false; } let ff = fold(f); qs.iter().any(|q| ff.contains(q.as_str())) })
}

// ---------- descarga ----------

async fn fetch_bytes(src: &str, ua: &str) -> Result<Vec<u8>, String> {
    let bytes = if src.starts_with("http://") || src.starts_with("https://") {
        let client = reqwest::Client::builder()
            .user_agent(if ua.is_empty() { "Mozilla/5.0" } else { ua })
            .timeout(Duration::from_secs(240))
            .build()
            .map_err(|e| e.to_string())?;
        let res = client.get(src).send().await.map_err(|e| format!("No se pudo descargar: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("El servidor respondió HTTP {} para {}", res.status().as_u16(), src));
        }
        res.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        std::fs::read(src.trim_start_matches("file://")).map_err(|e| format!("No se pudo leer {src}: {e}"))?
    };
    if bytes.len() > 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(&bytes[..]).read_to_end(&mut out).map_err(|e| format!("gzip: {e}"))?;
        return Ok(out);
    }
    Ok(bytes)
}

// ---------- M3U ----------

fn parse_attrs(line: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let b = line.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i].is_ascii_alphanumeric() || b[i] == b'-' || b[i] == b'_' {
            let start = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'-' || b[i] == b'_') {
                i += 1;
            }
            if i + 1 < b.len() && b[i] == b'=' && b[i + 1] == b'"' {
                let vstart = i + 2;
                if let Some(end) = line[vstart..].find('"') {
                    out.insert(line[start..i].to_lowercase(), line[vstart..vstart + end].to_string());
                    i = vstart + end + 1;
                    continue;
                }
            }
        } else {
            i += 1;
        }
    }
    out
}

fn parse_m3u(text: &str) -> Vec<Channel> {
    let mut out = Vec::new();
    let mut cur: Option<Channel> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("#EXTINF") {
            let attrs = parse_attrs(line);
            let name = match line.rfind("\",") {
                Some(q) => line[q + 2..].trim().to_string(),
                None => line.splitn(2, ',').nth(1).unwrap_or("").trim().to_string(),
            };
            let get = |k: &str| attrs.get(k).cloned().unwrap_or_default();
            let tvg_name = get("tvg-name");
            cur = Some(Channel {
                key: 0,
                tvg_id: get("tvg-id"),
                name: if name.is_empty() { if tvg_name.is_empty() { "Canal".into() } else { tvg_name.clone() } } else { name },
                tvg_name,
                logo: get("tvg-logo"),
                group: { let g = get("group-title"); if g.is_empty() { "Sin grupo".into() } else { g } },
                url: String::new(),
                epg_id: None,
                kind: String::from("live"),
                country: String::new(), sport: String::new(), network: String::new(),
            });
        } else if !line.is_empty() && !line.starts_with('#') {
            if let Some(mut ch) = cur.take() {
                ch.url = line.to_string();
                ch.kind = if line.contains("/movie/") { "movie" } else if line.contains("/series/") { "series" } else { "live" }.to_string();
                ch.key = out.len();
                classify(&mut ch);
                out.push(ch);
            }
        }
    }
    out
}

// ---------- clasificación: país, deporte, cadena ----------

const COUNTRIES: &[(&str, &str)] = &[
    ("ES", "España"), ("ESPAÑA", "España"), ("ESPANA", "España"), ("SPAIN", "España"),
    ("US", "Estados Unidos"), ("USA", "Estados Unidos"), ("UK", "Reino Unido"), ("MX", "México"), ("MEXICO", "México"),
    ("AR", "Argentina"), ("ARGENTINA", "Argentina"), ("CO", "Colombia"), ("COLOMBIA", "Colombia"), ("CL", "Chile"), ("CHILE", "Chile"),
    ("PE", "Perú"), ("PERU", "Perú"), ("VE", "Venezuela"), ("VENEZUELA", "Venezuela"), ("EC", "Ecuador"), ("ECUADOR", "Ecuador"),
    ("UY", "Uruguay"), ("URUGUAY", "Uruguay"), ("PY", "Paraguay"), ("BO", "Bolivia"), ("CR", "Costa Rica"), ("PA", "Panamá"),
    ("DO", "República Dominicana"), ("PR", "Puerto Rico"), ("CU", "Cuba"), ("GT", "Guatemala"), ("HN", "Honduras"), ("SV", "El Salvador"), ("NI", "Nicaragua"),
    ("BR", "Brasil"), ("BRASIL", "Brasil"), ("BRAZIL", "Brasil"), ("PT", "Portugal"), ("PORTUGAL", "Portugal"), ("FR", "Francia"), ("FRANCE", "Francia"),
    ("IT", "Italia"), ("ITALY", "Italia"), ("DE", "Alemania"), ("GERMANY", "Alemania"), ("NL", "Países Bajos"), ("BE", "Bélgica"), ("CH", "Suiza"),
    ("CA", "Canadá"), ("CANADA", "Canadá"), ("LATINO", "Latino"), ("LATIN", "Latino"), ("LAT", "Latino"), ("INDIA", "India"), ("IN", "India"),
    ("TR", "Turquía"), ("GR", "Grecia"), ("PL", "Polonia"), ("RO", "Rumanía"), ("RU", "Rusia"), ("ARABIC", "Árabe"), ("ARAB", "Árabe"),
    ("AU", "Australia"), ("ENGLISH", "Inglés"), ("EN", "Inglés"), ("24/7", "24/7"),
];

const SPORTS: &[(&str, &[&str])] = &[
    ("Fútbol", &["futbol", "football", "soccer", "laliga", "la liga", "premier", "bundesliga", "serie a", "ligue 1", "champions", "campeones", "libertadores", "mls", "copa", "dazn laliga", "liga mx", "eredivisie", "calcio", "futebol", "gol ", "goltv", "win sports"]),
    ("Fútbol americano", &["nfl", "american football", "college football", "ncaaf"]),
    ("Béisbol", &["beisbol", "béisbol", "baseball", "mlb", "lidom", "lmp", "lvbp"]),
    ("Básquet", &["basket", "baloncesto", "nba", "acb", "euroleague", "euroliga", "ncaab", "wnba"]),
    ("Tenis", &["tenis", "tennis", "atp", "wta", "roland", "wimbledon"]),
    ("Motor", &["formula", "fórmula", "f1", "motogp", "moto gp", "nascar", "indycar", "rally", "dakar", "motor"]),
    ("Golf", &["golf", "pga"]),
    ("Combate", &["ufc", "boxeo", "boxing", "mma", "wwe", "lucha", "wrestling", "bellator", "kombat"]),
    ("Hockey", &["hockey", "nhl"]),
    ("Ciclismo", &["ciclismo", "cycling", "tour de france", "vuelta", "giro"]),
    ("Rugby", &["rugby"]),
    ("Cricket", &["cricket"]),
    ("Deportes", &["deporte", "sport", "espn", "eurosport", "dazn", "tudn", "fox sports", "tnt sports", "bein", "sky sports", "directv sports", "dsports", "tyc", "nbc sports", "cbs sports", "bt sport", "movistar deportes", "teledeporte", "m+ deportes", "#vamos", "vamos"]),
];

const NETWORKS: &[(&str, &[&str])] = &[
    ("ESPN", &["espn"]), ("DirecTV Sports", &["directv sports", "dsports", "dgo"]), ("TNT Sports", &["tnt sports", "tnt deportes"]),
    ("DAZN", &["dazn"]), ("Movistar+", &["movistar", "m+ ", "m+", "#vamos", "vamos"]), ("Fox Sports", &["fox sports", "foxsports"]),
    ("beIN Sports", &["bein"]), ("Sky Sports", &["sky sports", "sky sport"]), ("TUDN", &["tudn", "univision deportes"]), ("TyC Sports", &["tyc"]),
    ("Win Sports", &["win sports"]), ("Eurosport", &["eurosport"]), ("LaLiga TV", &["laliga tv", "laligatv"]), ("GolTV", &["goltv", "gol tv"]),
    ("NBA TV", &["nba tv"]), ("MLB Network", &["mlb network", "mlb net"]), ("NFL Network", &["nfl network", "nfl net", "nfl redzone"]),
    ("Canal+", &["canal+", "canal +"]), ("Claro Sports", &["claro sports"]), ("Teledeporte", &["teledeporte"]), ("ESPN Deportes", &["espn deportes"]),
    ("Fox Deportes", &["fox deportes"]), ("Azteca Deportes", &["azteca deportes"]), ("NBC Sports", &["nbc sports", "nbcsn"]), ("CBS Sports", &["cbs sports"]),
    ("Bally Sports", &["bally"]), ("MSG", &["msg "]), ("Paramount+", &["paramount"]), ("Premier Sports", &["premier sports"]),
];

/// Logo de marca de cada cadena deportiva (barra lateral y respaldo para canales sin logo). URLs de la base
/// pública iptv-org (https://github.com/iptv-org/database).
const NETWORK_LOGOS: &[(&str, &str)] = &[
    ("ESPN", "https://imgx.fubo.tv/station_logos/espn-hd_c.png"),
    ("DirecTV Sports", "https://upload.wikimedia.org/wikipedia/commons/thumb/c/ca/DirecTV_Sports_Latin_America_%282018%29.png/960px-DirecTV_Sports_Latin_America_%282018%29.png"),
    ("TNT Sports", "https://upload.wikimedia.org/wikipedia/commons/thumb/d/d3/TNT_Sports_2021_logo.svg/960px-TNT_Sports_2021_logo.svg.png"),
    ("DAZN", "https://i.imgur.com/2Z2EmZF.png"),
    ("Movistar+", "https://i.imgur.com/yGQGDoi.png"),
    ("Fox Sports", "https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/FOX_Sports_logo.svg/960px-FOX_Sports_logo.svg.png"),
    ("beIN Sports", "https://i.imgur.com/RLrMBlm.png"),
    ("Sky Sports", "https://d2n0069hmnqmmx.cloudfront.net/epgdata/1.0/newchanlogos/512/512/skychb1301.png"),
    ("TUDN", "https://i.imgur.com/oT5CAvd.png"),
    ("TyC Sports", "https://upload.wikimedia.org/wikipedia/commons/thumb/5/54/TyC_Sports_logo.svg/960px-TyC_Sports_logo.svg.png"),
    ("Win Sports", "https://i.imgur.com/DuSSrHV.png"),
    ("Eurosport", "https://i.imgur.com/olQJgm7.png"),
    ("LaLiga TV", "https://i.imgur.com/ilay5Jr.png"),
    ("NBA TV", "https://upload.wikimedia.org/wikipedia/en/thumb/d/d2/NBA_TV.svg/960px-NBA_TV.svg.png"),
    ("MLB Network", "https://i.imgur.com/sA5V39D.png"),
    ("NFL Network", "https://upload.wikimedia.org/wikipedia/en/thumb/8/8f/NFL_Network_logo.svg/960px-NFL_Network_logo.svg.png"),
    ("Canal+", "https://i.imgur.com/5HcyMnW.png"),
    ("Claro Sports", "https://i.imgur.com/n0kd17r.png"),
    ("Teledeporte", "https://i.ibb.co/0jxLdjnY/TDP.png"),
    ("ESPN Deportes", "https://imgx.fubo.tv/station_logos/espn-hd-deportes_c.png"),
    ("Fox Deportes", "https://upload.wikimedia.org/wikipedia/commons/thumb/3/3b/FOX_Deportes_logo.png/960px-FOX_Deportes_logo.png"),
    ("Bally Sports", "https://i.imgur.com/SmZoEph.png"),
    ("MSG", "https://i.imgur.com/SEQFh0P.png"),
    ("Paramount+", "https://upload.wikimedia.org/wikipedia/commons/thumb/9/9f/Paramount_Network.svg/960px-Paramount_Network.svg.png"),
    ("Premier Sports", "https://i.imgur.com/BURPHzI.png"),
];

fn network_logo(name: &str) -> Option<&'static str> {
    NETWORK_LOGOS.iter().find(|(n, _)| *n == name).map(|(_, u)| *u)
}

/// Nombre de canal normalizado para buscar su logo: sin prefijo de país ("|ES|", "ES:", "ES -"), sin
/// etiquetas de calidad ni apellidos del proveedor, en minúsculas y sin tildes. "|ES| DAZN LALIGA 3 FHD (HEVC)" → "dazn laliga 3".
fn logo_key(name: &str) -> String {
    const DROP: [&str; 20] = ["hd", "fhd", "uhd", "4k", "sd", "hevc", "h265", "h.265", "raw", "vip", "fullhd", "backup", "orange", "1080p", "720p", "low", "hq", "plus", "tv", "channel"];
    let mut n = name.trim().to_string();
    // "|ES| …", "ES: …", "ES - …", "ES | …"
    if let Some(r) = n.strip_prefix('|') { if let Some(i) = r.find('|') { n = r[i + 1..].to_string(); } }
    for sep in [": ", " - ", " | "] {
        if let Some(i) = n.find(sep) { if i <= 4 && n[..i].chars().all(|c| c.is_ascii_alphabetic()) { n = n[i + sep.len()..].to_string(); } }
    }
    // paréntesis y corchetes fuera
    let mut out = String::new(); let mut depth = 0;
    for c in n.chars() { match c { '(' | '[' => depth += 1, ')' | ']' => depth -= 1, _ if depth <= 0 => out.push(c), _ => {} } }
    let f = fold(&out).replace("m+ ", "movistar ").replace("liga de campeones", "liga campeones");
    f.split(|c: char| !c.is_alphanumeric() && c != '+').filter(|t| !t.is_empty() && !DROP.contains(t)).collect::<Vec<_>>().join(" ")
}

/// Código de país ISO de un canal según su país clasificado ("España" → "ES").
fn country_code(country: &str) -> Option<&'static str> {
    COUNTRIES.iter().find(|(code, n)| *n == country && code.len() == 2).map(|(c, _)| *c)
}

/// Base de logos (iptv-org): nombre normalizado → URL, con y sin país ("es|dazn laliga" y "dazn laliga").
/// Se descarga una vez por semana a `logo_db.json` junto a la configuración.
async fn load_logo_db(app: &AppHandle) -> HashMap<String, String> {
    let state = app.state::<AppState>();
    let path = state.config_path.parent().map(|d| d.join("logo_db.json")).unwrap_or_else(|| PathBuf::from("logo_db.json"));
    let fresh = std::fs::metadata(&path).and_then(|m| m.modified()).ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok()).map(|d| d < Duration::from_secs(7 * 24 * 3600)).unwrap_or(false);
    if fresh {
        if let Some(m) = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()) { return m; }
    }
    let chs = http_json("https://iptv-org.github.io/api/channels.json", PLUTO_UA, 120).await;
    let logos = http_json("https://iptv-org.github.io/api/logos.json", PLUTO_UA, 120).await;
    let (Ok(chs), Ok(logos)) = (chs, logos) else {
        return std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    };
    // logo por id de canal: el primero sin "feed" y que no sea SVG; si no, cualquiera que no sea SVG
    let mut by_id: HashMap<String, (bool, String)> = HashMap::new();
    for l in logos.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let id = json_str(&l["channel"]); let url = json_str(&l["url"]);
        if id.is_empty() || url.is_empty() || json_str(&l["format"]).eq_ignore_ascii_case("svg") { continue; }
        let generic = l["feed"].is_null();
        match by_id.get(&id) { Some((g, _)) if *g || !generic => {}, _ => { by_id.insert(id, (generic, url)); } }
    }
    let mut map: HashMap<String, String> = HashMap::new();
    for c in chs.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let Some((_, url)) = by_id.get(&json_str(&c["id"])) else { continue };
        let cc = json_str(&c["country"]).to_lowercase();
        let mut names = vec![json_str(&c["name"])];
        for a in c["alt_names"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) { names.push(json_str(a)); }
        for n in names {
            let k = logo_key(&n); if k.is_empty() { continue; }
            let flat = k.replace(' ', "");
            map.entry(format!("{cc}|{k}")).or_insert_with(|| url.clone());
            map.entry(k.clone()).or_insert_with(|| url.clone());
            if flat != k { map.entry(format!("{cc}|{flat}")).or_insert_with(|| url.clone()); map.entry(flat).or_insert_with(|| url.clone()); }
        }
    }
    if !map.is_empty() { let _ = std::fs::write(&path, serde_json::to_string(&map).unwrap_or_default()); }
    map
}

/// Rellena el logo de los canales que vienen sin él: por nombre (con país y sin él), sin el número final
/// ("DAZN LaLiga 3" → "DAZN LaLiga") y, como último recurso, el logo de su cadena.
fn fill_logos(channels: &mut [Channel], db: &HashMap<String, String>) -> usize {
    let mut filled = 0;
    for ch in channels.iter_mut() {
        if !ch.logo.is_empty() || ch.kind != "live" { continue; }
        let key = logo_key(&ch.name);
        if key.is_empty() { continue; }
        let cc = country_code(&ch.country).map(|c| c.to_lowercase());
        let no_num = key.trim_end_matches(|c: char| c.is_ascii_digit() || c == ' ').to_string();
        let mut cands: Vec<String> = Vec::new();
        let flat = key.replace(' ', "");
        if let Some(cc) = &cc { cands.push(format!("{cc}|{key}")); cands.push(format!("{cc}|{flat}")); }
        cands.push(key.clone()); cands.push(flat);
        if no_num != key && !no_num.is_empty() {
            if let Some(cc) = &cc { cands.push(format!("{cc}|{no_num}")); }
            cands.push(no_num);
        }
        let hit = cands.iter().find_map(|k| db.get(k)).cloned().or_else(|| network_logo(&ch.network).map(|s| s.to_string()));
        if let Some(u) = hit { ch.logo = u; filled += 1; }
    }
    filled
}

fn classify(ch: &mut Channel) {
    let g = ch.group.trim();
    let name_f = fold(&ch.name);
    let group_f = fold(g);
    // país: prefijo del grupo ("ES - FUTBOL", "ESPAÑA - Drama", "US: Locals") o del nombre ("|ES| ...")
    let prefix = g.split(|c| c == '-' || c == ':' || c == '|' || c == '>')
        .next().unwrap_or("").trim().to_uppercase();
    let name_prefix = ch.name.trim().strip_prefix('|').and_then(|r| r.split('|').next()).map(|x| x.trim().to_uppercase()).unwrap_or_default();
    let mut country = String::new();
    for cand in [prefix.as_str(), name_prefix.as_str()] {
        if cand.is_empty() { continue; }
        if let Some((_, n)) = COUNTRIES.iter().find(|(code, _)| *code == cand) { country = n.to_string(); break; }
    }
    ch.country = if country.is_empty() { "Otros".into() } else { country };
    // deporte: primero el grupo, luego el nombre
    let hay = format!("{group_f} {name_f}");
    for (sport, kws) in SPORTS {
        if kws.iter().any(|k| hay.contains(k)) { ch.sport = sport.to_string(); break; }
    }
    // cadena: por nombre del canal
    for (net, kws) in NETWORKS {
        if kws.iter().any(|k| name_f.contains(k)) { ch.network = net.to_string(); break; }
    }
}

#[derive(Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct FavItem {
    pub kind: String, // "live" | "movie" | "series"
    pub id: String,   // directo: URL del stream; vod: stream_id / series_id
    pub name: String,
    pub icon: String,
    pub ext: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FavList {
    pub id: String,
    pub name: String,
    pub items: Vec<FavItem>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListCount { pub id: String, pub name: String, pub count: usize }

/// Entrada del historial: una película o serie (con posición para seguir viendo) o un canal en directo (veces y tiempo visto).
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HistItem {
    pub kind: String,   // "live" | "movie" | "series"
    pub id: String,     // directo: URL del canal; vod: "movie:URL" o "series:TMDB|nombre"
    pub name: String,
    pub subtitle: String,
    pub poster: String,
    pub updated: i64,   // ms
    pub position: f64,  // segundos (vod)
    pub duration: f64,  // segundos (vod)
    pub plays: u32,     // directo
    pub seconds: f64,   // directo: tiempo total visto
    pub key: usize,     // directo: índice del canal en la última lista
    /// vod: el PlayItem completo para reanudar (sin funciones)
    pub play: Option<serde_json::Value>,
}

fn save_history(state: &AppState) {
    let h = state.history.lock().unwrap();
    if let Some(dir) = state.history_path.parent() { let _ = std::fs::create_dir_all(dir); }
    let _ = std::fs::write(&state.history_path, serde_json::to_string(&*h).unwrap_or_default());
}

/// Programa deportivo de la guía (uno por título: el mismo partido en varios canales se junta).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SportEvent { pub channel: ChannelView, pub programme: Programme, pub live: bool, pub others: usize }

fn save_favs(state: &AppState) {
    let favs = state.favs.lock().unwrap();
    if let Some(dir) = state.favs_path.parent() { let _ = std::fs::create_dir_all(dir); }
    let _ = std::fs::write(&state.favs_path, serde_json::to_string_pretty(&*favs).unwrap_or_default());
}

fn fav_ids(state: &AppState, list_id: &str) -> Option<HashSet<String>> {
    if list_id.is_empty() { return None; }
    let favs = state.favs.lock().unwrap();
    Some(favs.iter().find(|l| l.id == list_id).map(|l| l.items.iter().filter(|i| i.kind == "live").map(|i| i.id.clone()).collect()).unwrap_or_default())
}

#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Filter {
    pub group: String,
    pub country: String,
    pub sport: String,
    pub network: String,
    pub list: String, // id de una lista de favoritos
}
impl Filter {
    fn pass(&self, ch: &Channel, favs: Option<&HashSet<String>>) -> bool {
        self.accepts(ch) && favs.map_or(true, |s| s.contains(&ch.url))
    }
    fn accepts(&self, ch: &Channel) -> bool {
        ch.kind == "live"
            && (self.group.is_empty() || ch.group == self.group)
            && (self.country.is_empty() || ch.country == self.country)
            && (self.sport.is_empty() || ch.sport == self.sport || (self.sport == "Deportes" && !ch.sport.is_empty()))
            && (self.network.is_empty() || ch.network == self.network)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facets {
    pub lists: Vec<ListCount>,
    pub countries: Vec<GroupCount>,
    pub sports: Vec<GroupCount>,
    pub networks: Vec<GroupCount>,
    pub groups: Vec<GroupCount>,
}

// ---------- XMLTV ----------

struct Epg {
    names: HashMap<String, Vec<String>>,
    programmes: HashMap<String, Vec<Programme>>,
}

fn parse_xmltv(text: &str) -> Result<Epg, String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(text);
    reader.config_mut().trim_text(true);
    let mut names: HashMap<String, Vec<String>> = HashMap::new();
    let mut programmes: HashMap<String, Vec<Programme>> = HashMap::new();

    let mut cur_channel: Option<String> = None;
    let mut cur_prog: Option<(String, Programme)> = None; // (epg channel id, programa)
    let mut field = String::new(); // elemento de texto actual dentro de programme/channel
    let mut buf = String::new();

    loop {
        match reader.read_event() {
            Err(e) => return Err(format!("EPG mal formado: {e}")),
            Ok(Event::Eof) => break,
            Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let attr = |k: &[u8]| -> String {
                    e.attributes().flatten().find(|a| a.key.as_ref() == k)
                        .and_then(|a| a.unescape_value().ok()).map(|v| v.to_string()).unwrap_or_default()
                };
                match tag.as_str() {
                    "channel" => cur_channel = Some(attr(b"id")),
                    "programme" => {
                        let p = Programme {
                            start: parse_xmltv_time(&attr(b"start")).unwrap_or(0),
                            stop: parse_xmltv_time(&attr(b"stop")).unwrap_or(0),
                            title: String::new(), subtitle: String::new(), desc: String::new(), category: String::new(),
                        };
                        cur_prog = Some((attr(b"channel"), p));
                    }
                    "display-name" | "title" | "sub-title" | "desc" | "category" => { field = tag; buf.clear(); }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if !field.is_empty() { buf.push_str(&t.unescape().unwrap_or_default()); }
            }
            Ok(Event::CData(c)) => {
                if !field.is_empty() { buf.push_str(&String::from_utf8_lossy(&c)); }
            }
            Ok(Event::End(e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "channel" => { cur_channel = None; }
                    "programme" => {
                        if let Some((id, p)) = cur_prog.take() {
                            if p.start > 0 { programmes.entry(id).or_default().push(p); }
                        }
                    }
                    "display-name" => {
                        if let Some(id) = &cur_channel { names.entry(id.clone()).or_default().push(buf.trim().to_string()); }
                        field.clear();
                    }
                    "title" | "sub-title" | "desc" | "category" => {
                        if let Some((_, p)) = cur_prog.as_mut() {
                            let v = buf.trim().to_string();
                            match tag.as_str() {
                                "title" => if p.title.is_empty() { p.title = v },
                                "sub-title" => if p.subtitle.is_empty() { p.subtitle = v },
                                "desc" => if p.desc.is_empty() { p.desc = v },
                                _ => { if !v.is_empty() { if !p.category.is_empty() { p.category.push_str(", "); } p.category.push_str(&v); } }
                            }
                        }
                        field.clear();
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    for list in programmes.values_mut() {
        list.sort_by_key(|p| p.start);
    }
    Ok(Epg { names, programmes })
}

// ---------- cruce canal <-> EPG ----------

fn link_epg(channels: &mut [Channel], names: &HashMap<String, Vec<String>>, programmes: &HashMap<String, Vec<Programme>>) -> usize {
    let mut by_name: HashMap<String, String> = HashMap::new();
    for (id, dns) in names {
        by_name.entry(norm_name(id)).or_insert_with(|| id.clone());
        for d in dns {
            by_name.entry(norm_name(d)).or_insert_with(|| id.clone());
        }
    }
    for id in programmes.keys() {
        by_name.entry(norm_name(id)).or_insert_with(|| id.clone());
    }
    let mut linked = 0;
    for ch in channels.iter_mut() {
        ch.epg_id = if !ch.tvg_id.is_empty() && programmes.contains_key(&ch.tvg_id) {
            Some(ch.tvg_id.clone())
        } else {
            by_name.get(&norm_name(&ch.tvg_name)).or_else(|| by_name.get(&norm_name(&ch.name))).cloned()
        };
        if ch.epg_id.as_ref().map(|id| programmes.contains_key(id)).unwrap_or(false) {
            linked += 1;
        }
    }
    linked
}

fn now_and_next(list: Option<&Vec<Programme>>, t: i64) -> (Option<Programme>, Option<Programme>) {
    let Some(list) = list else { return (None, None) };
    for (i, p) in list.iter().enumerate() {
        let stop = if p.stop > 0 { p.stop } else { list.get(i + 1).map(|n| n.start).unwrap_or(i64::MAX) };
        if p.start <= t && t < stop {
            return (Some(p.clone()), list.get(i + 1).cloned());
        }
        if p.start > t {
            return (None, Some(p.clone()));
        }
    }
    (None, None)
}

fn view(store: &Store, ch: &Channel, t: i64) -> ChannelView {
    let list = ch.epg_id.as_ref().and_then(|id| store.programmes.get(id));
    let (now, next) = now_and_next(list, t);
    ChannelView {
        key: ch.key, name: ch.name.clone(), group: ch.group.clone(), logo: ch.logo.clone(), url: ch.url.clone(),
        has_epg: list.is_some(), sport: ch.sport.clone(), now, next,
    }
}

// ---------- recarga ----------

async fn do_reload(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.loading.swap(true, Ordering::SeqCst) {
        return Ok(()); // ya en curso
    }
    let cfg = state.config.lock().unwrap().clone();
    let result: Result<(Vec<Channel>, Option<Epg>), String> = async {
        let m3u = if cfg.m3u_url.is_empty() { Vec::new() } else { fetch_bytes(&cfg.m3u_url, &cfg.user_agent).await? };
        let epg = if cfg.epg_url.is_empty() { None } else { Some(fetch_bytes(&cfg.epg_url, &cfg.user_agent).await?) };
        tauri::async_runtime::spawn_blocking(move || -> Result<(Vec<Channel>, Option<Epg>), String> {
            let channels = parse_m3u(&String::from_utf8_lossy(&m3u));
            let epg = match epg { Some(b) => Some(parse_xmltv(&String::from_utf8_lossy(&b))?), None => None };
            Ok((channels, epg))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    .await;
    let logo_db = if result.is_ok() { load_logo_db(&app).await } else { HashMap::new() };

    {
        let mut store = state.store.lock().unwrap();
        match result {
            Ok((mut channels, epg)) => {
                let n = fill_logos(&mut channels, &logo_db);
                if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[logos] base {} nombres, {} canales completados", logo_db.len(), n); }
                if let Some(epg) = epg {
                    store.programmes = epg.programmes;
                    store.linked = link_epg(&mut channels, &epg.names, &store.programmes);
                } else {
                    let names = HashMap::new();
                    store.linked = link_epg(&mut channels, &names, &store.programmes);
                }
                store.channels = channels;
                store.last_update = Some(iso_now());
                store.error = None;
            }
            Err(e) => store.error = Some(e),
        }
    }
    state.loading.store(false, Ordering::SeqCst);
    let _ = app.emit("guide-updated", ());
    let err = state.store.lock().unwrap().error.clone();
    match err { Some(e) => Err(e), None => Ok(()) }
}

// ---------- servidor HLS local ----------

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 { return None; }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

fn sniff_image_type(b: &[u8]) -> &'static str {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) { "image/png" }
    else if b.starts_with(&[0xFF, 0xD8]) { "image/jpeg" }
    else if b.starts_with(b"GIF8") { "image/gif" }
    else if b.len() > 12 && &b[8..12] == b"WEBP" { "image/webp" }
    else if b.starts_with(b"<svg") || b.starts_with(b"<?xml") { "image/svg+xml" }
    else { "application/octet-stream" }
}

/// Sirve /vod/<url en hex>: reenvía el archivo del proveedor tal cual (MP4) con el User-Agent correcto y
/// las peticiones de rango del reproductor, para que WebKit lo trate como un vídeo normal con barra de tiempo.
/// Descargas simultáneas al proveedor desde el proxy: WebKit lanza varias peticiones de rango a la vez y la
/// cuenta admite pocas conexiones, así que las demás esperan su turno en vez de recibir un rechazo.
static VOD_SLOTS: (Mutex<usize>, std::sync::Condvar) = (Mutex::new(0), std::sync::Condvar::new());
const VOD_MAX_CONCURRENT: usize = 2;
struct VodSlot;
impl VodSlot {
    fn acquire() -> VodSlot {
        let (m, cv) = &VOD_SLOTS;
        let mut n = m.lock().unwrap();
        while *n >= VOD_MAX_CONCURRENT { n = cv.wait(n).unwrap(); }
        *n += 1;
        VodSlot
    }
}
impl Drop for VodSlot { fn drop(&mut self) { let (m, cv) = &VOD_SLOTS; *m.lock().unwrap() -= 1; cv.notify_one(); } }

fn serve_vod(req: tiny_http::Request, hex: &str, ua: &str) {
    let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k, v).unwrap();
    let _slot = VodSlot::acquire();
    let url = hex_decode(hex).and_then(|b| String::from_utf8(b).ok()).unwrap_or_default();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        let _ = req.respond(tiny_http::Response::from_string("url inválida").with_status_code(400));
        return;
    }
    let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_string());
    let client = match reqwest::blocking::Client::builder().user_agent(if ua.is_empty() { "Mozilla/5.0" } else { ua })
        .timeout(Duration::from_secs(60)).build() { Ok(c) => c, Err(_) => { let _ = req.respond(tiny_http::Response::from_string("error").with_status_code(500)); return; } };
    let mut r = client.get(&url);
    if let Some(rg) = &range { r = r.header("Range", rg); }
    let res = match r.send() { Ok(r) => r, Err(_) => { let _ = req.respond(tiny_http::Response::from_string("no disponible").with_status_code(502)); return; } };
    let up_status = res.status().as_u16();
    if up_status != 200 && up_status != 206 { let _ = req.respond(tiny_http::Response::from_string("no disponible").with_status_code(up_status)); return; }
    let len = res.content_length().map(|l| l as usize);
    let mut headers = vec![h("Content-Type", "video/mp4"), h("Accept-Ranges", "bytes"), h("Access-Control-Allow-Origin", "*"), h("Cache-Control", "no-store")];
    // el proveedor contesta 206 incluso sin Range: al reproductor solo se le devuelve 206 si él pidió un rango
    let status = if range.is_some() && up_status == 206 { 206 } else { 200 };
    if status == 206 { if let Some(cr) = res.headers().get("Content-Range").and_then(|v| v.to_str().ok()) { headers.push(h("Content-Range", cr)); } }
    let resp = tiny_http::Response::new(tiny_http::StatusCode(status), headers, res, len, None);
    let _ = req.respond(resp);
}

/// Sirve /img/<url en hex>: descarga la imagen con el User-Agent del proveedor y la guarda en caché.
fn serve_image(req: tiny_http::Request, hex: &str, img_dir: &Path, ua: &str) {
    let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k, v).unwrap();
    let url = hex_decode(hex).and_then(|b| String::from_utf8(b).ok()).unwrap_or_default();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        let _ = req.respond(tiny_http::Response::from_string("url inválida").with_status_code(400));
        return;
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&url, &mut hasher);
    let file = img_dir.join(format!("{:016x}", std::hash::Hasher::finish(&hasher)));
    let data = match std::fs::read(&file) {
        Ok(d) if !d.is_empty() => d,
        _ => {
            // logos de bases públicas (imgur, Wikimedia…): User-Agent de navegador; los del proveedor, el suyo
            let public_host = ["imgur.com", "wikimedia.org", "wikipedia.org", "postimg.cc", "ibb.co", "fubo.tv", "cloudfront.net", "githubusercontent.com", "nocookie.net"].iter().any(|h| url.contains(h));
            let client = reqwest::blocking::Client::builder()
                .user_agent(if public_host || ua.is_empty() { PLUTO_UA } else { ua })
                .timeout(Duration::from_secs(20)).build();
            let got = client.ok().and_then(|c| c.get(&url).send().ok()).filter(|r| r.status().is_success()).and_then(|r| r.bytes().ok());
            match got {
                Some(b) if !b.is_empty() && sniff_image_type(&b) != "application/octet-stream" => { let _ = std::fs::write(&file, &b); b.to_vec() }
                _ => { let _ = req.respond(tiny_http::Response::from_string("no disponible").with_status_code(404)); return; }
            }
        }
    };
    let ct = sniff_image_type(&data);
    let _ = req.respond(tiny_http::Response::from_data(data)
        .with_header(h("Content-Type", ct))
        .with_header(h("Access-Control-Allow-Origin", "*"))
        .with_header(h("Cache-Control", "public, max-age=604800")));
}

fn start_hls_server(dir: PathBuf, img_dir: PathBuf, subs_dir: PathBuf, ua: std::sync::Arc<Mutex<String>>) -> u16 {
    let server = tiny_http::Server::http("127.0.0.1:0").expect("no se pudo abrir el servidor HLS local");
    let port = match server.server_addr() {
        tiny_http::ListenAddr::IP(a) => a.port(),
        _ => 0,
    };
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let path = req.url().trim_start_matches('/').split('?').next().unwrap_or("").to_string();
            if let Some(hex) = path.strip_prefix("img/") {
                let (hex, img_dir, ua) = (hex.to_string(), img_dir.clone(), ua.lock().unwrap().clone());
                std::thread::spawn(move || serve_image(req, &hex, &img_dir, &ua));
                continue;
            }
            if let Some(name) = path.strip_prefix("subs/") {
                let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k, v).unwrap();
                let ok = !name.is_empty() && !name.contains("..") && !name.contains('/') && name.ends_with(".vtt");
                let data = if ok { std::fs::read(subs_dir.join(name)).ok() } else { None };
                let _ = match data {
                    Some(d) => req.respond(tiny_http::Response::from_data(d).with_header(h("Content-Type", "text/vtt; charset=utf-8")).with_header(h("Access-Control-Allow-Origin", "*")).with_header(h("Cache-Control", "no-cache"))),
                    None => req.respond(tiny_http::Response::from_string("no encontrado").with_status_code(404)),
                };
                continue;
            }
            if let Some(hex) = path.strip_prefix("vod/") {
                let (hex, ua) = (hex.to_string(), ua.lock().unwrap().clone());
                std::thread::spawn(move || serve_vod(req, &hex, &ua));
                continue;
            }
            let file = dir.join(&path);
            let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k, v).unwrap();
            if path.is_empty() || path.contains("..") || !file.is_file() {
                let _ = req.respond(tiny_http::Response::from_string("no encontrado").with_status_code(404));
                continue;
            }
            let ct = match file.extension().and_then(|e| e.to_str()) {
                Some("m3u8") => "application/vnd.apple.mpegurl",
                Some("ts") => "video/mp2t",
                Some("m4s") | Some("mp4") => "video/mp4",
                Some("vtt") => "text/vtt; charset=utf-8",
                Some("jpg") | Some("jpeg") => "image/jpeg",
                Some("png") => "image/png",
                _ => "application/octet-stream",
            };
            let data = std::fs::read(&file).unwrap_or_default();
            let _ = req.respond(
                tiny_http::Response::from_data(data)
                    .with_header(h("Content-Type", ct))
                    .with_header(h("Access-Control-Allow-Origin", "*"))
                    .with_header(h("Cache-Control", "no-cache, no-store")),
            );
        }
    });
    port
}

fn find_ffmpeg() -> Option<PathBuf> {
    for p in ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"] {
        if Path::new(p).is_file() { return Some(PathBuf::from(p)); }
    }
    if let Ok(path) = std::env::var("PATH") {
        for d in path.split(':') {
            let c = Path::new(d).join("ffmpeg");
            if c.is_file() { return Some(c); }
        }
    }
    None
}

fn installed_players() -> Vec<String> {
    ["VLC", "IINA", "mpv"].iter()
        .filter(|a| Path::new(&format!("/Applications/{a}.app")).exists())
        .map(|a| a.to_string())
        .collect()
}

/// Mata al hijo (/bin/sh) y a todo su grupo de procesos (ffmpeg incluido).
/// `child.kill()` a secas solo mataría al sh y dejaría ffmpeg huérfano escribiendo en la carpeta HLS.
fn kill_tree(child: &mut Child) {
    let _ = Command::new("kill").args(["-TERM", &format!("-{}", child.id())]).status();
    let _ = child.kill();
    let _ = child.wait();
    // por si ffmpeg aún no ha salido: SIGKILL al grupo y breve espera
    let _ = Command::new("kill").args(["-KILL", &format!("-{}", child.id())]).status();
    std::thread::sleep(Duration::from_millis(100));
}

fn stop_player(state: &AppState, slot: u8) {
    if let Some(mut child) = state.players.lock().unwrap().remove(&slot) {
        kill_tree(&mut child);
    }
}

/// Carpeta HLS de una ranura (cada ranura tiene la suya para que arrancar una no borre la otra).
fn slot_dir(state: &AppState, slot: u8) -> PathBuf {
    state.hls_dir.join(format!("s{slot}"))
}

/// Al arrancar: elimina ffmpeg de instancias anteriores que sigan escribiendo en nuestra carpeta HLS.
fn kill_stale_ffmpeg() {
    // solo procesos ffmpeg que escriban en nuestra carpeta HLS (no cualquier comando que mencione la ruta)
    let _ = Command::new("pkill").args(["-f", "^/[^ ]*/ffmpeg .*guia-iptv-hls"]).status();
}

// ---------- favoritos ----------

#[tauri::command]
fn fav_lists(state: State<'_, AppState>) -> Vec<FavList> {
    state.favs.lock().unwrap().clone()
}

#[tauri::command]
fn fav_create(state: State<'_, AppState>, name: String) -> Vec<FavList> {
    let name = name.trim().to_string();
    if !name.is_empty() {
        let id = format!("l{}", now_ms());
        state.favs.lock().unwrap().push(FavList { id, name, items: Vec::new() });
        save_favs(&state);
    }
    state.favs.lock().unwrap().clone()
}

#[tauri::command]
fn fav_rename(state: State<'_, AppState>, id: String, name: String) -> Vec<FavList> {
    let name = name.trim().to_string();
    if !name.is_empty() {
        if let Some(l) = state.favs.lock().unwrap().iter_mut().find(|l| l.id == id) { l.name = name; }
        save_favs(&state);
    }
    state.favs.lock().unwrap().clone()
}

#[tauri::command]
fn fav_delete(state: State<'_, AppState>, id: String) -> Vec<FavList> {
    {
        let mut favs = state.favs.lock().unwrap();
        if favs.len() > 1 { favs.retain(|l| l.id != id); }
    }
    save_favs(&state);
    state.favs.lock().unwrap().clone()
}

/// Añade (on=true) o quita un elemento de una lista.
#[tauri::command]
fn fav_set(state: State<'_, AppState>, list_id: String, item: FavItem, on: bool) -> Vec<FavList> {
    {
        let mut favs = state.favs.lock().unwrap();
        if let Some(l) = favs.iter_mut().find(|l| l.id == list_id) {
            l.items.retain(|i| !(i.kind == item.kind && i.id == item.id));
            if on { l.items.push(item); }
        }
    }
    save_favs(&state);
    state.favs.lock().unwrap().clone()
}

// ---------- historial ----------

#[tauri::command]
fn history_list(state: State<'_, AppState>) -> Vec<HistItem> {
    state.history.lock().unwrap().clone()
}

/// Inserta o sustituye la entrada (misma kind+id) y la deja la primera; como mucho 300 entradas.
#[tauri::command]
fn history_set(state: State<'_, AppState>, item: HistItem) -> Vec<HistItem> {
    {
        let mut h = state.history.lock().unwrap();
        h.retain(|i| !(i.kind == item.kind && i.id == item.id));
        h.insert(0, item);
        h.truncate(300);
    }
    save_history(&state);
    state.history.lock().unwrap().clone()
}

#[tauri::command]
fn history_remove(state: State<'_, AppState>, kind: String, id: String) -> Vec<HistItem> {
    state.history.lock().unwrap().retain(|i| !(i.kind == kind && i.id == id));
    save_history(&state);
    state.history.lock().unwrap().clone()
}

/// Canal por URL (el índice cambia al recargar la lista; la URL no).
#[tauri::command]
fn channel_by_url(state: State<'_, AppState>, url: String) -> Option<ChannelView> {
    let store = state.store.lock().unwrap();
    let t = now_ms();
    store.channels.iter().find(|c| c.url == url).map(|c| view(&store, c, t))
}

/// Calidad aparente por el nombre del canal (menor es mejor): 4K < FHD < HD < resto.
fn quality_rank(name: &str) -> u8 {
    let n = fold(name);
    if n.contains("4k") || n.contains("uhd") { 0 } else if n.contains("fhd") || n.contains("1080") { 1 } else if n.contains("hd") { 2 } else { 3 }
}

/// Programas deportivos en emisión y de las próximas `hours` horas, uno por título, para la portada.
/// Se consideran los canales clasificados como deporte y los programas con categoría deportiva.
#[tauri::command]
fn sports_events(state: State<'_, AppState>, hours: i64, limit: usize) -> Vec<SportEvent> {
    let store = state.store.lock().unwrap();
    let t = now_ms();
    let horizon = t + hours.max(1) * 3600 * 1000;
    let generic = ["programacion", "sin informacion", "no information", "sin titulo", "a determinar", "por determinar", "to be announced", "deportes", "sports", "cine", "noticias"];
    let filler = ["por determinar", "a determinar", "to be announced", "sin programa", "no programme", "no information"];
    // nombre del canal sin etiquetas de país/calidad, para detectar la guía de relleno "título = canal"
    let bare = |n: &str| fold(n).replace(|c: char| !c.is_alphanumeric(), " ").split_whitespace()
        .filter(|w| !matches!(*w, "fhd" | "hd" | "uhd" | "4k" | "1080p" | "720p" | "es" | "gb" | "us" | "pt" | "fr" | "it" | "de")).collect::<Vec<_>>().join(" ");
    let mut by: HashMap<String, (ChannelView, Programme, usize)> = HashMap::new();
    for ch in store.channels.iter().filter(|c| c.kind == "live") {
        let Some(list) = ch.epg_id.as_ref().and_then(|id| store.programmes.get(id)) else { continue };
        let chname = bare(&ch.name);
        for p in list {
            if p.stop <= t || p.start > horizon { continue; }
            let cat = fold(&p.category);
            let sporty = !ch.sport.is_empty() || cat.contains("deporte") || cat.contains("sport") || cat.contains("futbol") || cat.contains("football");
            if !sporty { continue; }
            let title = fold(p.title.trim());
            if title.len() < 6 || generic.iter().any(|g| title.starts_with(g)) { continue; }
            // relleno: el título es el nombre del canal, o el texto dice "por determinar"
            let tb = bare(&p.title);
            if tb == chname || chname.starts_with(&tb) || tb.starts_with(&chname) { continue; }
            let desc = fold(&p.desc);
            if filler.iter().any(|f| title.contains(f) || desc.contains(f)) { continue; }
            match by.get_mut(&title) {
                Some(e) => {
                    e.2 += 1;
                    // mejor calidad, o igual calidad y emisión que empieza antes (previa incluida)
                    if quality_rank(&ch.name) < quality_rank(&e.0.name) || (quality_rank(&ch.name) == quality_rank(&e.0.name) && p.start < e.1.start) {
                        e.0 = view(&store, ch, t); e.1 = p.clone();
                    }
                }
                None => { by.insert(title, (view(&store, ch, t), p.clone(), 0)); }
            }
        }
    }
    let mut out: Vec<SportEvent> = by.into_values().map(|(channel, programme, others)| SportEvent { live: programme.start <= t, channel, programme, others }).collect();
    // en directo primero; dentro, los que parecen un partido ("A - B", "A vs B") antes que el resto; luego por hora
    let matchy = |p: &Programme| { let t = fold(&p.title); t.contains(" - ") || t.contains(" vs") || t.contains(" v ") || t.contains(" x ") || t.contains(" at ") };
    out.sort_by(|a, b| b.live.cmp(&a.live).then(matchy(&b.programme).cmp(&matchy(&a.programme))).then(a.programme.start.cmp(&b.programme.start)));
    out.truncate(limit.max(1));
    out
}

// ---------- API Xtream (películas y series) ----------

struct Creds { host: String, user: String, pass: String }

/// Saca servidor, usuario y contraseña de la URL get.php de la lista.
fn xtream_creds(cfg: &Config) -> Option<Creds> {
    let u = &cfg.m3u_url;
    if !u.contains("get.php") { return None; }
    let host = u.split("/get.php").next()?.to_string();
    let qs = u.split('?').nth(1)?;
    let mut user = None; let mut pass = None;
    for kv in qs.split('&') {
        let mut it = kv.splitn(2, '=');
        match (it.next(), it.next()) {
            (Some("username"), Some(v)) => user = Some(v.to_string()),
            (Some("password"), Some(v)) => pass = Some(v.to_string()),
            _ => {}
        }
    }
    Some(Creds { host, user: user?, pass: pass? })
}

async fn http_json(url: &str, ua: &str, timeout: u64) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .user_agent(if ua.is_empty() { "Mozilla/5.0" } else { ua })
        .timeout(Duration::from_secs(timeout))
        .build().map_err(|e| e.to_string())?;
    let res = client.get(url).send().await.map_err(|e| format!("No se pudo conectar: {e}"))?;
    if !res.status().is_success() { return Err(format!("El servidor respondió HTTP {}", res.status().as_u16())); }
    let text = res.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|_| "La respuesta no es JSON válido".to_string())
}

/// Llama a player_api.php con caché en memoria (6 h para listas, 24 h para fichas).
async fn xtream(app: &AppHandle, action: &str, extra: &str, ttl_secs: u64) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let (cfg, key) = { let c = state.config.lock().unwrap().clone(); (c, format!("{action}?{extra}")) };
    if let Some((t, v)) = state.api_cache.lock().unwrap().get(&key) {
        if t.elapsed() < Duration::from_secs(ttl_secs) { return Ok(v.clone()); }
    }
    let c = xtream_creds(&cfg).ok_or("La lista no es de tipo Xtream (get.php): películas y series no disponibles")?;
    let url = format!("{}/player_api.php?username={}&password={}&action={}{}", c.host, c.user, c.pass, action, if extra.is_empty() { String::new() } else { format!("&{extra}") });
    let v = http_json(&url, &cfg.user_agent, 120).await?;
    state.api_cache.lock().unwrap().insert(key, (std::time::Instant::now(), v.clone()));
    Ok(v)
}

// ---------- Pluto TV (catálogo gratuito con anuncios, HLS sin DRM) ----------

#[derive(Clone)]
struct PlutoSession { token: String, params: String, stitcher: String, at: std::time::Instant }

const PLUTO_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

async fn http_json_bearer(url: &str, token: &str) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder().user_agent(PLUTO_UA).timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let res = client.get(url).bearer_auth(token).send().await.map_err(|e| format!("No se pudo conectar con Pluto TV: {e}"))?;
    if !res.status().is_success() { return Err(format!("Pluto TV respondió HTTP {}", res.status().as_u16())); }
    res.json().await.map_err(|_| "La respuesta de Pluto TV no es JSON válido".to_string())
}

/// Arranca (o reutiliza) una sesión anónima de Pluto TV: token para la API y parámetros del stitcher de vídeo.
async fn pluto_session(app: &AppHandle) -> Result<PlutoSession, String> {
    let state = app.state::<AppState>();
    if let Some(s) = state.pluto.lock().unwrap().clone() {
        if s.at.elapsed() < Duration::from_secs(3600) { return Ok(s); }
    }
    let n = now_ms() as u64;
    let id = format!("{:08x}-{:04x}-4000-8000-{:012x}", (n & 0xffff_ffff) as u32, ((n >> 32) & 0xffff) as u16, n & 0xffff_ffff_ffff);
    let url = format!("https://boot.pluto.tv/v4/start?appName=web&appVersion=9.0.0&deviceVersion=120.0.0&deviceModel=web&deviceMake=chrome&deviceType=web&clientID={id}&clientModelNumber=1.0.0&serverSideAds=false");
    let v = http_json(&url, PLUTO_UA, 20).await?;
    let s = PlutoSession {
        token: json_str(&v["sessionToken"]),
        params: json_str(&v["stitcherParams"]),
        stitcher: { let s = json_str(&v["servers"]["stitcher"]); if s.is_empty() { "https://cfd-v4-service-channel-stitcher-use1-1.prd.pluto.tv".into() } else { s } },
        at: std::time::Instant::now(),
    };
    if s.token.is_empty() || s.params.is_empty() { return Err("Pluto TV no devolvió sesión (¿país sin servicio?)".into()); }
    *state.pluto.lock().unwrap() = Some(s.clone());
    Ok(s)
}

/// Catálogo bajo demanda de Pluto TV (categorías con sus títulos), en caché 1 h.
async fn pluto_catalog(app: &AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    if !state.config.lock().unwrap().pluto { return Ok(serde_json::json!({ "categories": [] })); }
    if let Some((t, v)) = state.api_cache.lock().unwrap().get("pluto:catalog") {
        if t.elapsed() < Duration::from_secs(3600) { return Ok(v.clone()); }
    }
    let s = pluto_session(app).await?;
    let v = http_json_bearer("https://service-vod.clusters.pluto.tv/v4/vod/categories?includeItems=true&itemsPerPage=500&offset=0&page=1", &s.token).await?;
    state.api_cache.lock().unwrap().insert("pluto:catalog".into(), (std::time::Instant::now(), v.clone()));
    Ok(v)
}

fn pluto_poster(it: &serde_json::Value) -> String {
    // póster vertical si lo hay; si no, la imagen 16:9
    if let Some(c) = it["covers"].as_array() {
        if let Some(p) = c.iter().find(|c| json_str(&c["aspectRatio"]) == "347:500") { return json_str(&p["url"]); }
    }
    json_str(&it["poster16_9"]["path"])
}

fn pluto_people(it: &serde_json::Value, key: &str) -> String {
    it["clip"][key].as_array().map(|a| a.iter().map(json_str).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

/// Títulos de Pluto TV con la forma de las listas Xtream, para que la interfaz los trate igual que los del proveedor.
/// `kind`: "movie" | "series". Devuelve (categorías, títulos).
async fn pluto_lists(app: &AppHandle, kind: &str) -> (Vec<serde_json::Value>, Vec<serde_json::Value>) {
    let cat = match pluto_catalog(app).await { Ok(v) => v, Err(_) => return (vec![], vec![]) };
    let want = if kind == "series" { "series" } else { "movie" };
    let now_secs = now_ms() / 1000;
    let mut cats: Vec<serde_json::Value> = Vec::new();
    let mut items: Vec<serde_json::Value> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for c in cat["categories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let cname = json_str(&c["name"]);
        let cid = format!("pluto:{}", json_str(&c["_id"]));
        if cname.eq_ignore_ascii_case("hero carousel") { continue; }
        let recent = fold(&cname).contains("recien");
        let mut used = false;
        for it in c["items"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            if json_str(&it["type"]) != want { continue; }
            let id = json_str(&it["_id"]);
            if id.is_empty() { continue; }
            used = true;
            if !seen.insert(id.clone()) {
                // ya añadido desde otra categoría: si esta es "recién llegadas", márcalo como nuevo
                if recent { if let Some(prev) = items.iter_mut().find(|p| json_str(&p["pluto_id"]) == id) { prev["added"] = serde_json::Value::String(now_secs.to_string()); prev["last_modified"] = serde_json::Value::String(now_secs.to_string()); } }
                continue;
            }
            let added = if recent { now_secs.to_string() } else { "0".to_string() };
            let plot = { let s = json_str(&it["summary"]); if s.is_empty() { json_str(&it["description"]) } else { s } };
            let date = json_str(&it["clip"]["originalReleaseDate"]).chars().take(10).collect::<String>();
            let v = if want == "movie" {
                serde_json::json!({
                    "stream_id": format!("pluto:{id}"), "pluto_id": id, "name": json_str(&it["name"]), "stream_icon": pluto_poster(it),
                    "rating": 0, "category_id": cid, "release_date": date, "genre": json_str(&it["genre"]),
                    "cast": pluto_people(it, "actors"), "director": pluto_people(it, "directors"), "plot": plot, "tmdb_id": "",
                    "container_extension": "m3u8", "added": added, "duration_secs": it["duration"].as_i64().unwrap_or(0) / 1000, "source": "Pluto TV",
                })
            } else {
                serde_json::json!({
                    "series_id": format!("pluto:{id}"), "pluto_id": id, "name": json_str(&it["name"]), "cover": pluto_poster(it),
                    "rating": 0, "category_id": cid, "releaseDate": date, "genre": json_str(&it["genre"]), "cast": "", "plot": plot,
                    "tmdb_id": "", "last_modified": added, "source": "Pluto TV",
                })
            };
            items.push(v);
        }
        if used { cats.push(serde_json::json!({ "category_id": cid, "category_name": format!("Pluto TV - {cname}") })); }
    }
    (cats, items)
}

/// Ficha de un título de Pluto TV con la forma de get_vod_info / get_series_info.
async fn pluto_info(app: &AppHandle, kind: &str, id: &str) -> Result<serde_json::Value, String> {
    let s = pluto_session(app).await?;
    if kind == "series" {
        let v = http_json_bearer(&format!("https://service-vod.clusters.pluto.tv/v4/vod/series/{id}/seasons?includeItems=true&offset=0&page=1"), &s.token).await?;
        let mut episodes = serde_json::Map::new();
        for season in v["seasons"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            let sn = season["number"].as_i64().unwrap_or(1);
            let eps: Vec<serde_json::Value> = season["episodes"].as_array().map(|a| a.as_slice()).unwrap_or(&[]).iter().map(|e| serde_json::json!({
                "id": format!("pluto:{}", json_str(&e["_id"])), "episode_num": e["number"].as_i64().unwrap_or(0), "season": sn,
                "title": json_str(&e["name"]), "container_extension": "m3u8",
                "info": { "plot": json_str(&e["description"]), "duration_secs": e["duration"].as_i64().unwrap_or(0) / 1000, "movie_image": json_str(&e["poster16_9"]["path"]) },
            })).collect();
            if !eps.is_empty() { episodes.insert(sn.to_string(), serde_json::Value::Array(eps)); }
        }
        let plot = { let p = json_str(&v["summary"]); if p.is_empty() { json_str(&v["description"]) } else { p } };
        return Ok(serde_json::json!({
            "info": { "name": json_str(&v["name"]), "plot": plot,
                      "genre": json_str(&v["genre"]), "cast": "", "director": "", "cover": pluto_poster(&v), "rating": 0, "tmdb_id": "" },
            "episodes": episodes,
        }));
    }
    let (_, items) = pluto_lists(app, "movie").await;
    let it = items.into_iter().find(|p| json_str(&p["pluto_id"]) == id).ok_or("Título no encontrado en Pluto TV")?;
    Ok(serde_json::json!({
        "info": { "name": it["name"], "plot": it["plot"], "genre": it["genre"], "cast": it["cast"], "director": it["director"], "releasedate": it["release_date"],
                  "duration_secs": it["duration_secs"], "movie_image": it["stream_icon"], "rating": 0, "tmdb_id": "" },
        "movie_data": { "stream_id": it["stream_id"], "name": it["name"], "container_extension": "m3u8" },
    }))
}

/// kind: "movie" | "series"
#[tauri::command]
async fn vod_categories(app: AppHandle, kind: String) -> Result<serde_json::Value, String> {
    let own = xtream(&app, if kind == "series" { "get_series_categories" } else { "get_vod_categories" }, "", 6 * 3600).await;
    let (pcats, _) = pluto_lists(&app, &kind).await;
    match own {
        Ok(mut v) => { if let Some(a) = v.as_array_mut() { a.extend(pcats); } Ok(v) }
        Err(e) => if pcats.is_empty() { Err(e) } else { Ok(serde_json::Value::Array(pcats)) },
    }
}

/// Lista de películas o series con la fecha de estreno (`release_date`) fusionada desde la caché
/// de metadatos; arranca en segundo plano la descarga de las fechas que falten.
#[tauri::command]
async fn vod_list(app: AppHandle, kind: String) -> Result<serde_json::Value, String> {
    let kind = if kind == "series" { "series".to_string() } else { "movie".to_string() };
    let own = xtream(&app, if kind == "series" { "get_series" } else { "get_vod_streams" }, "", 6 * 3600).await;
    let (_, pluto_items) = pluto_lists(&app, &kind).await;
    let mut v = match own {
        Ok(v) => v,
        Err(e) => if pluto_items.is_empty() { return Err(e) } else { serde_json::Value::Array(vec![]) },
    };
    let state = app.state::<AppState>();
    let id_key = if kind == "series" { "series_id" } else { "stream_id" };
    let mut missing: Vec<String> = Vec::new();
    if let Some(arr) = v.as_array_mut() {
        let meta = state.vod_meta.lock().unwrap();
        for it in arr.iter_mut() {
            let id = json_str(&it[id_key]);
            let known = meta.get(&format!("{kind}:{id}"));
            let date = match known { Some(d) => d.clone(), None => { missing.push(id.clone()); String::new() } };
            if date.is_empty() {
                // sin fecha del proveedor: año entre paréntesis en el nombre, si lo hay
                if let Some(y) = year_in_name(&json_str(&it["name"])) { it["release_date"] = serde_json::Value::String(y); }
            } else { it["release_date"] = serde_json::Value::String(date); }
        }
    }
    if !missing.is_empty() { enrich_vod_meta(app.clone(), kind, missing); }
    // los títulos de Pluto TV van al final, ya con su fecha de estreno (no pasan por el enriquecimiento Xtream)
    if let Some(arr) = v.as_array_mut() { arr.extend(pluto_items); }
    Ok(v)
}

fn json_str(v: &serde_json::Value) -> String {
    match v { serde_json::Value::String(s) => s.clone(), serde_json::Value::Number(n) => n.to_string(), _ => String::new() }
}

fn year_in_name(name: &str) -> Option<String> {
    let b = name.as_bytes();
    (0..b.len().saturating_sub(5)).rev().find_map(|i| {
        if b[i] == b'(' && b[i + 5] == b')' && b[i + 1..i + 5].iter().all(|c| c.is_ascii_digit()) {
            let y = &name[i + 1..i + 5];
            if y.starts_with("19") || y.starts_with("20") { return Some(y.to_string()); }
        }
        None
    })
}

/// Fecha de estreno de un detalle Xtream: película → info.releasedate; serie → info.releaseDate o la
/// fecha más antigua de sus episodios.
fn release_date_of(kind: &str, d: &serde_json::Value) -> String {
    let info = &d["info"];
    let direct = ["releasedate", "release_date", "releaseDate"].iter().map(|k| json_str(&info[*k])).find(|x| x.len() >= 4);
    if let Some(x) = direct { return x; }
    if kind == "movie" {
        return ["releasedate", "release_date"].iter().map(|k| json_str(&d["movie_data"][*k])).find(|x| x.len() >= 4).unwrap_or_default();
    }
    let mut best = String::new();
    if let Some(seasons) = d["episodes"].as_object() {
        for eps in seasons.values() {
            for e in eps.as_array().map(|a| a.iter()).into_iter().flatten() {
                let x = ["releaseDate", "release_date", "releasedate", "air_date"].iter().map(|k| json_str(&e["info"][*k])).find(|x| x.len() >= 4).unwrap_or_default();
                if x.len() >= 4 && (best.is_empty() || x < best) { best = x; }
            }
        }
    }
    best
}

fn save_vod_meta(state: &AppState) {
    let meta = state.vod_meta.lock().unwrap();
    let _ = std::fs::write(&state.vod_meta_path, serde_json::to_string(&*meta).unwrap_or_default());
}

/// Descarga en segundo plano (4 a la vez) la fecha de estreno de los títulos que no están en la caché.
/// Las peticiones se encolan: si ya hay una descarga en marcha (p. ej. series), las películas esperan su turno.
fn enrich_vod_meta(app: AppHandle, kind: String, ids: Vec<String>) {
    let state = app.state::<AppState>();
    {
        let mut q = state.meta_queue.lock().unwrap();
        if q.iter().any(|(k, _)| *k == kind) { return; }
        state.meta_progress.lock().unwrap().1 += ids.len();
        q.push((kind, ids));
    }
    if state.meta_running.swap(true, Ordering::SeqCst) { return; }
    *state.meta_progress.lock().unwrap() = { let q = state.meta_queue.lock().unwrap(); (0, q.iter().map(|(_, v)| v.len()).sum()) };
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut n = 0usize;
        loop {
            let job = state.meta_queue.lock().unwrap().first().cloned();
            let Some((kind, ids)) = job else { break };
            let cfg = state.config.lock().unwrap().clone();
            if let Some(c) = xtream_creds(&cfg) {
                let (action, param) = if kind == "series" { ("get_series_info", "series_id") } else { ("get_vod_info", "vod_id") };
                let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(4));
                let mut tasks = Vec::new();
                for id in ids {
                    let url = format!("{}/player_api.php?username={}&password={}&action={}&{}={}", c.host, c.user, c.pass, action, param, id);
                    let (ua, sem, kind) = (cfg.user_agent.clone(), sem.clone(), kind.clone());
                    tasks.push(tauri::async_runtime::spawn(async move {
                        let _p = sem.acquire().await.ok();
                        let d = http_json(&url, &ua, 40).await.unwrap_or(serde_json::Value::Null);
                        (id, d, kind)
                    }));
                }
                for t in tasks {
                    if let Ok((id, d, kind)) = t.await {
                        // un fallo de red no se apunta: se reintentará en la próxima carga
                        if !d.is_null() { state.vod_meta.lock().unwrap().insert(format!("{kind}:{id}"), release_date_of(&kind, &d)); }
                        n += 1;
                        state.meta_progress.lock().unwrap().0 = n;
                        if n % 50 == 0 { save_vod_meta(&state); let _ = app.emit("vod-meta", n as i64); }
                    }
                }
                save_vod_meta(&state);
            }
            state.meta_queue.lock().unwrap().retain(|(k, _)| *k != kind);
            state.api_cache.lock().unwrap().retain(|k, _| !k.starts_with("get_series:") && !k.starts_with("get_vod_streams:"));
        }
        state.meta_running.store(false, Ordering::SeqCst);
        let _ = app.emit("vod-meta", -1i64);
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaProgress { pub done: usize, pub total: usize, pub running: bool }

#[tauri::command]
fn vod_meta_progress(state: State<'_, AppState>) -> MetaProgress {
    let (done, total) = *state.meta_progress.lock().unwrap();
    MetaProgress { done, total, running: state.meta_running.load(Ordering::SeqCst) }
}

#[tauri::command]
async fn vod_info(app: AppHandle, kind: String, id: String) -> Result<serde_json::Value, String> {
    if let Some(pid) = id.strip_prefix("pluto:") {
        let pid: String = pid.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        return pluto_info(&app, &kind, &pid).await;
    }
    let id: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
    if kind == "series" { xtream(&app, "get_series_info", &format!("series_id={id}"), 24 * 3600).await }
    else { xtream(&app, "get_vod_info", &format!("vod_id={id}"), 24 * 3600).await }
}

/// URL de reproducción de una película o episodio.
#[tauri::command]
async fn vod_url(app: AppHandle, kind: String, id: String, ext: String) -> Result<String, String> {
    if let Some(pid) = id.strip_prefix("pluto:") {
        // Pluto TV: HLS del stitcher (con sus anuncios), sin DRM; lo reproduce el webview directamente
        let pid: String = pid.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let s = pluto_session(&app).await?;
        return Ok(format!("{}/stitch/hls/episode/{}/master.m3u8?{}&jwt={}", s.stitcher, pid, s.params, s.token));
    }
    let state = app.state::<AppState>();
    let cfg = state.config.lock().unwrap().clone();
    let c = xtream_creds(&cfg).ok_or("Lista sin credenciales Xtream")?;
    let id: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
    let ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let ext = if ext.is_empty() { "mp4".to_string() } else { ext };
    Ok(format!("{}/{}/{}/{}/{}.{}", c.host, if kind == "series" { "series" } else { "movie" }, c.user, c.pass, id, ext))
}

/// Proxy opcional a TMDB (solo rutas de lectura) si el usuario puso su clave en ⚙︎.
#[tauri::command]
async fn tmdb(app: AppHandle, path: String, query: String) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let cfg = state.config.lock().unwrap().clone();
    if cfg.tmdb_key.is_empty() { return Err("Sin clave de TMDB".into()); }
    if path.contains("..") || path.contains('?') || !path.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '_' || c == '-') {
        return Err("Ruta TMDB inválida".into());
    }
    let key = format!("tmdb:{path}?{query}");
    if let Some((t, v)) = state.api_cache.lock().unwrap().get(&key) {
        if t.elapsed() < Duration::from_secs(24 * 3600) { return Ok(v.clone()); }
    }
    let url = format!("https://api.themoviedb.org/3/{}?api_key={}&language=es-ES{}", path.trim_start_matches('/'), cfg.tmdb_key, if query.is_empty() { String::new() } else { format!("&{query}") });
    let v = http_json(&url, "GuiaIPTV/1.0", 30).await?;
    state.api_cache.lock().unwrap().insert(key, (std::time::Instant::now(), v.clone()));
    Ok(v)
}

// ---------- fotos de actores ----------

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn wiki_thumb(v: &serde_json::Value) -> Option<String> {
    v.get("query")?.get("pages")?.as_object()?.values()
        .find_map(|p| p.get("thumbnail")?.get("source")?.as_str().map(|s| s.to_string()))
}

/// Foto de un actor: TMDB si hay clave; si no, la imagen de su página de Wikipedia (es, luego en).
#[tauri::command]
async fn person_photo(app: AppHandle, name: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let name = name.trim().to_string();
    if name.is_empty() { return Ok(String::new()); }
    let key = format!("photo:{name}");
    if let Some((t, v)) = state.api_cache.lock().unwrap().get(&key) {
        if t.elapsed() < Duration::from_secs(7 * 24 * 3600) { return Ok(v.as_str().unwrap_or("").to_string()); }
    }
    let tmdb_key = state.config.lock().unwrap().tmdb_key.clone();
    let mut photo = String::new();
    if !tmdb_key.is_empty() {
        let url = format!("https://api.themoviedb.org/3/search/person?api_key={}&query={}", tmdb_key, url_encode(&name));
        if let Ok(v) = http_json(&url, "GuiaIPTV/1.0", 20).await {
            if let Some(p) = v.get("results").and_then(|r| r.get(0)).and_then(|r| r.get("profile_path")).and_then(|p| p.as_str()) {
                photo = format!("https://image.tmdb.org/t/p/w185{p}");
            }
        }
    }
    if photo.is_empty() {
        let ua = "GuiaIPTV/1.0 (aplicacion local de escritorio)";
        'langs: for lang in ["es", "en"] {
            let exact = format!("https://{lang}.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages&piprop=thumbnail&pithumbsize=240&redirects=1&titles={}", url_encode(&name));
            if let Ok(v) = http_json(&exact, ua, 15).await { if let Some(t) = wiki_thumb(&v) { photo = t; break 'langs; } }
            let search = format!("https://{lang}.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages&piprop=thumbnail&pithumbsize=240&generator=search&gsrlimit=1&gsrsearch={}", url_encode(&format!("{name} actor")));
            if let Ok(v) = http_json(&search, ua, 15).await { if let Some(t) = wiki_thumb(&v) { photo = t; break 'langs; } }
        }
    }
    state.api_cache.lock().unwrap().insert(key, (std::time::Instant::now(), serde_json::Value::String(photo.clone())));
    Ok(photo)
}

// ---------- datos deportivos en vivo (ESPN, API pública) ----------

/// host: "site" (site.api.espn.com) | "web" (site.web.api.espn.com). Caché de 45 s.
#[tauri::command]
async fn espn(app: AppHandle, host: String, path: String, query: String) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    if !path.starts_with("apis/") || path.contains("..") || !path.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c)) {
        return Err("Ruta ESPN inválida".into());
    }
    if !query.chars().all(|c| c.is_ascii_alphanumeric() || "=&._-,".contains(c)) { return Err("Consulta inválida".into()); }
    let base = if host == "web" { "https://site.web.api.espn.com" } else { "https://site.api.espn.com" };
    let key = format!("espn:{base}/{path}?{query}");
    if let Some((t, v)) = state.api_cache.lock().unwrap().get(&key) {
        if t.elapsed() < Duration::from_secs(45) { return Ok(v.clone()); }
    }
    let url = format!("{base}/{path}{}", if query.is_empty() { String::new() } else { format!("?{query}") });
    let v = http_json(&url, "Mozilla/5.0", 20).await?;
    state.api_cache.lock().unwrap().insert(key, (std::time::Instant::now(), v.clone()));
    Ok(v)
}

// ---------- comandos ----------

#[tauri::command]
fn get_status(state: State<'_, AppState>) -> Status {
    let store = state.store.lock().unwrap();
    Status {
        config: state.config.lock().unwrap().clone(),
        channels: store.channels.iter().filter(|c| c.kind == "live").count(),
        vod: store.channels.iter().filter(|c| c.kind != "live").count(),
        epg_channels: store.programmes.len(),
        linked: store.linked,
        last_update: store.last_update.clone(),
        error: store.error.clone(),
        loading: state.loading.load(Ordering::SeqCst),
        ffmpeg: find_ffmpeg().map(|p| p.to_string_lossy().to_string()),
        players: installed_players(),
        port: state.port,
    }
}

#[tauri::command]
async fn set_config(app: AppHandle, config: Config) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut cfg = state.config.lock().unwrap();
        cfg.m3u_url = config.m3u_url.trim().to_string();
        cfg.epg_url = config.epg_url.trim().to_string();
        cfg.refresh_minutes = config.refresh_minutes.max(15);
        cfg.user_agent = config.user_agent.trim().to_string();
        cfg.tmdb_key = config.tmdb_key.trim().to_string();
        cfg.os_key = config.os_key.trim().to_string();
        cfg.os_user = config.os_user.trim().to_string();
        cfg.os_pass = config.os_pass.clone();
        cfg.subdl_key = config.subdl_key.trim().to_string();
        *state.server_ua.lock().unwrap() = cfg.user_agent.clone();
        state.api_cache.lock().unwrap().clear();
        if let Some(dir) = state.config_path.parent() { let _ = std::fs::create_dir_all(dir); }
        std::fs::write(&state.config_path, serde_json::to_string_pretty(&*cfg).unwrap()).map_err(|e| e.to_string())?;
    }
    do_reload(app).await
}

#[tauri::command]
async fn reload(app: AppHandle) -> Result<(), String> {
    do_reload(app).await
}

#[tauri::command]
fn get_groups(state: State<'_, AppState>) -> Vec<GroupCount> {
    get_facets(state).groups
}

fn count_by<'a>(it: impl Iterator<Item = &'a str>, keep_order: bool) -> Vec<GroupCount> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    let mut order: Vec<&str> = Vec::new();
    for k in it {
        if k.is_empty() { continue; }
        let e = counts.entry(k).or_insert_with(|| { order.push(k); 0 });
        *e += 1;
    }
    let mut v: Vec<GroupCount> = order.into_iter().map(|name| GroupCount { name: name.to_string(), count: counts[name], icon: String::new() }).collect();
    if !keep_order { v.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name))); }
    v
}

/// Conteos para la barra de filtros (solo canales en directo), respetando los demás filtros activos.
#[tauri::command]
fn get_facets_filtered(state: State<'_, AppState>, filter: Filter) -> Facets {
    let store = state.store.lock().unwrap();
    let live: Vec<&Channel> = store.channels.iter().filter(|c| c.kind == "live").collect();
    let f = |skip: &str| {
        let mut ff = filter.clone();
        match skip { "group" => ff.group.clear(), "country" => ff.country.clear(), "sport" => ff.sport.clear(), _ => ff.network.clear() }
        ff
    };
    let (fg, fc, fs, fn_) = (f("group"), f("country"), f("sport"), f("network"));
    let fv = fav_ids(&state, &filter.list);
    let fv = fv.as_ref();
    let mut sports = count_by(live.iter().filter(|c| fs.pass(c, fv)).map(|c| c.sport.as_str()), false);
    let total_sport: usize = live.iter().filter(|c| fs.pass(c, fv) && !c.sport.is_empty()).count();
    if total_sport > 0 { sports.insert(0, GroupCount { name: "Deportes".into(), count: total_sport, icon: String::new() }); sports.dedup_by(|a, b| a.name == b.name); }
    let mut networks = count_by(live.iter().filter(|c| fn_.pass(c, fv)).map(|c| c.network.as_str()), false);
    let mut groups = count_by(live.iter().filter(|c| fg.pass(c, fv)).map(|c| c.group.as_str()), true);
    // icono: logo del primer canal con logo de esa cadena / grupo
    for g in networks.iter_mut() { g.icon = network_logo(&g.name).map(|s| s.to_string()).unwrap_or_else(|| live.iter().find(|c| c.network == g.name && !c.logo.is_empty()).map(|c| c.logo.clone()).unwrap_or_default()); }
    for g in groups.iter_mut() { g.icon = live.iter().find(|c| c.group == g.name && !c.logo.is_empty()).map(|c| c.logo.clone()).unwrap_or_default(); }
    let lists = state.favs.lock().unwrap().iter().map(|l| ListCount { id: l.id.clone(), name: l.name.clone(), count: l.items.len() }).collect();
    Facets {
        lists,
        countries: count_by(live.iter().filter(|c| fc.pass(c, fv)).map(|c| c.country.as_str()), false),
        sports, networks, groups,
    }
}

fn get_facets(state: State<'_, AppState>) -> Facets {
    get_facets_filtered(state, Filter::default())
}

/// mode: "now" (busca en lo que se emite ahora + nombre de canal) | "channel" (solo nombre/grupo)
#[tauri::command]
fn search_now(state: State<'_, AppState>, q: String, mode: String, filter: Filter, only_epg: bool, limit: usize) -> Vec<ChannelView> {
    let store = state.store.lock().unwrap();
    let t = now_ms();
    let q = fold(q.trim());
    let qs = expand_query(&q);
    let fv = fav_ids(&state, &filter.list);
    let mut out = Vec::new();
    for ch in store.channels.iter().filter(|c| filter.pass(c, fv.as_ref())) {
        let v = view(&store, ch, t);
        if only_epg && !v.has_epg { continue; }
        if !q.is_empty() {
            let hit = if mode == "channel" {
                contains_any(&q, &[&ch.name, &ch.tvg_name, &ch.group])
            } else {
                let n = v.now.as_ref();
                contains_any_q(&qs, &[
                    n.map(|p| p.title.as_str()).unwrap_or(""),
                    n.map(|p| p.subtitle.as_str()).unwrap_or(""),
                    n.map(|p| p.desc.as_str()).unwrap_or(""),
                    n.map(|p| p.category.as_str()).unwrap_or(""),
                    &ch.name,
                ])
            };
            if !hit { continue; }
        }
        out.push(v);
        if out.len() >= limit.max(1) { break; }
    }
    out
}

/// programas que coinciden con q en las próximas `hours` horas
#[tauri::command]
fn search_later(state: State<'_, AppState>, q: String, filter: Filter, hours: i64, limit: usize) -> Vec<LaterItem> {
    let store = state.store.lock().unwrap();
    let t = now_ms();
    let horizon = t + hours.max(1) * 3600 * 1000;
    let q = fold(q.trim());
    let qs = expand_query(&q);
    let fv = fav_ids(&state, &filter.list);
    let mut out = Vec::new();
    for ch in store.channels.iter().filter(|c| filter.pass(c, fv.as_ref())) {
        let Some(list) = ch.epg_id.as_ref().and_then(|id| store.programmes.get(id)) else { continue };
        for p in list {
            if p.stop <= t || p.start > horizon { continue; }
            if !q.is_empty() && !contains_any_q(&qs, &[&p.title, &p.subtitle, &p.desc, &p.category]) { continue; }
            out.push(LaterItem { channel: view(&store, ch, t), programme: p.clone(), live: p.start <= t });
        }
    }
    out.sort_by_key(|i| i.programme.start);
    out.truncate(limit.max(1));
    out
}

#[tauri::command]
fn get_channel(state: State<'_, AppState>, key: usize) -> Result<ChannelDetail, String> {
    let store = state.store.lock().unwrap();
    let ch = store.channels.get(key).ok_or("Canal no encontrado")?;
    let t = now_ms();
    let schedule = ch.epg_id.as_ref().and_then(|id| store.programmes.get(id))
        .map(|l| l.iter().filter(|p| p.stop > t - 3600 * 1000 && p.start < t + 24 * 3600 * 1000).cloned().collect())
        .unwrap_or_default();
    Ok(ChannelDetail { view: view(&store, ch, t), schedule })
}

#[tauri::command]
fn categories_now(state: State<'_, AppState>, filter: Filter) -> Vec<GroupCount> {
    // categorías de lo que se emite ahora mismo, para los chips de búsqueda rápida
    let store = state.store.lock().unwrap();
    let t = now_ms();
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let fv = fav_ids(&state, &filter.list);
    for ch in store.channels.iter().filter(|c| filter.pass(c, fv.as_ref())) {
        let Some(id) = ch.epg_id.as_deref() else { continue };
        if !seen.insert(id) { continue; }
        if let (Some(p), _) = now_and_next(store.programmes.get(id), t) {
            for c in p.category.split(',').map(|c| c.trim()).filter(|c| !c.is_empty()) {
                *counts.entry(c.to_string()).or_insert(0) += 1;
            }
        }
    }
    let mut v: Vec<GroupCount> = counts.into_iter().map(|(name, count)| GroupCount { name, count, icon: String::new() }).collect();
    v.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name)));
    v.truncate(12);
    v
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridRow {
    pub key: usize,
    pub name: String,
    pub group: String,
    pub logo: String,
    pub url: String,
    pub has_epg: bool,
    pub programmes: Vec<Programme>,
}

/// Parrilla: canales en directo con sus programas dentro de la ventana [from, to] (ms epoch).
#[tauri::command]
fn get_grid(state: State<'_, AppState>, q: String, filter: Filter, only_epg: bool, from: i64, to: i64) -> Vec<GridRow> {
    let store = state.store.lock().unwrap();
    let q = fold(q.trim());
    let fv = fav_ids(&state, &filter.list);
    let mut out = Vec::new();
    for ch in store.channels.iter().filter(|c| filter.pass(c, fv.as_ref())) {
        if !q.is_empty() && !contains_any(&q, &[&ch.name, &ch.tvg_name, &ch.group]) { continue; }
        let list = ch.epg_id.as_ref().and_then(|id| store.programmes.get(id));
        if only_epg && list.is_none() { continue; }
        let programmes = list
            .map(|l| l.iter().filter(|p| p.stop > from && p.start < to).cloned().collect())
            .unwrap_or_default();
        out.push(GridRow { key: ch.key, name: ch.name.clone(), group: ch.group.clone(), logo: ch.logo.clone(), url: ch.url.clone(), has_epg: list.is_some(), programmes });
    }
    out
}

/// Una pista de audio o subtítulos del archivo (índice relativo a su tipo: a:0, a:1…, s:0…).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track { pub idx: usize, pub codec: String, pub lang: String, pub title: String, pub channels: u32 }

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe { pub video: String, pub video_tag: String, pub audio: Vec<Track>, pub subs: Vec<Track>, pub duration: f64 }

/// Códecs de subtítulos de texto que ffmpeg puede convertir a WebVTT (los de imagen, PGS/DVD, no).
fn is_text_sub(codec: &str) -> bool {
    matches!(codec, "subrip" | "srt" | "ass" | "ssa" | "webvtt" | "mov_text" | "text" | "ttml")
}

/// Sondea las pistas de un archivo (VOD) con ffprobe: una conexión corta que se cierra antes de lanzar ffmpeg.
fn probe_tracks(ffmpeg: &Path, url: &str, ua: &str) -> Option<Probe> {
    let ffprobe = ffmpeg.with_file_name("ffprobe");
    if !ffprobe.is_file() { return None; }
    let out = Command::new(ffprobe)
        .args(["-v", "error", "-user_agent", if ua.is_empty() { "Mozilla/5.0" } else { ua },
               "-show_entries", "format=duration:stream=index,codec_type,codec_name,codec_tag_string,channels:stream_tags=language,title",
               "-of", "json", url])
        .stdin(Stdio::null()).output().ok()?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let mut p = Probe::default();
    p.duration = json_str(&v["format"]["duration"]).parse().unwrap_or(0.0);
    for st in v["streams"].as_array()? {
        let kind = st["codec_type"].as_str().unwrap_or("");
        let codec = st["codec_name"].as_str().unwrap_or("").to_string();
        let tags = &st["tags"];
        let t = Track {
            idx: 0, codec: codec.clone(),
            lang: tags["language"].as_str().unwrap_or("").to_string(),
            title: tags["title"].as_str().unwrap_or("").to_string(),
            channels: st["channels"].as_u64().unwrap_or(0) as u32,
        };
        match kind {
            "video" if p.video.is_empty() => { p.video = codec; p.video_tag = json_str(&st["codec_tag_string"]).to_lowercase(); }
            "audio" => { let i = p.audio.len(); p.audio.push(Track { idx: i, ..t }); }
            "subtitle" => { let i = p.subs.len(); p.subs.push(Track { idx: i, ..t }); }
            _ => {}
        }
    }
    Some(p)
}

/// Nombre legible de una pista para el menú del reproductor.
fn track_name(t: &Track, fallback: &str) -> String {
    let lc = t.lang.to_lowercase();
    let lang = match lc.as_str() {
        "spa" | "es" | "esp" => "Español", "eng" | "en" => "English", "fra" | "fre" | "fr" => "Français",
        "deu" | "ger" | "de" => "Deutsch", "ita" | "it" => "Italiano", "por" | "pt" => "Português",
        "cat" => "Català", "eus" | "baq" => "Euskara", "glg" => "Galego", "jpn" | "ja" => "日本語",
        "lat" => "Latino", "und" | "" => "", other => other,
    }.to_string();
    // el título solo aporta si es corto y no es el nombre del idioma ni la etiqueta de un grupo de release
    let tl = t.title.trim().to_lowercase();
    let generic = ["spanish", "english", "french", "german", "italian", "portuguese", "castellano", "latino", "español", "latin", "japanese", "catalan", "forced", "sdh", "full", "cc"];
    let useful_title = !tl.is_empty() && tl.chars().count() <= 24 && !tl.contains("galaxy") && !tl.contains("rarbg") && !tl.contains("yts") && !tl.contains('!') && !tl.contains("www.")
        && !generic.contains(&tl.as_str()) && tl != lang.to_lowercase();
    let mut name = if !lang.is_empty() { lang.clone() } else if useful_title { t.title.trim().to_string() } else { fallback.to_string() };
    if useful_title && !lang.is_empty() { name = format!("{name} · {}", t.title.trim()); }
    if tl.contains("forced") || tl.contains("forzad") { name.push_str(" (forzados)"); }
    if tl.contains("sdh") || tl.contains("cc") && tl.len() <= 3 { name.push_str(" (SDH)"); }
    if t.channels > 2 { name.push_str(&format!(" {}.1", t.channels - 1)); }
    name.replace('"', "'")
}

/// Código de idioma ISO 639-1/2 tal cual para el atributo LANGUAGE (vacío si no hay).
fn track_lang(t: &Track) -> String { t.lang.trim().to_lowercase() }

/// Escribe la lista maestra HLS con las pistas de audio alternativas y los subtítulos WebVTT.
fn write_master(dir: &Path, probe: &Probe, ext: &[ExtSub], start: f64) -> std::io::Result<()> {
    let mut m = String::from("#EXTM3U\n#EXT-X-VERSION:7\n");
    // audio predeterminado: la primera pista en español si la hay; si no, la primera del archivo
    let default_idx = probe.audio.iter().position(|a| matches!(track_lang(a).as_str(), "spa" | "es" | "esp")).unwrap_or(0);
    for (i, a) in probe.audio.iter().enumerate() {
        let lang = track_lang(a);
        m.push_str(&format!("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"{}\",{}DEFAULT={},AUTOSELECT={},URI=\"stream_a{}.m3u8\"\n",
            track_name(a, &format!("Audio {}", i + 1)),
            if lang.is_empty() { String::new() } else { format!("LANGUAGE=\"{lang}\",") },
            if i == default_idx { "YES" } else { "NO" }, if i == default_idx { "YES" } else { "NO" }, a.idx));
    }
    let subs: Vec<&Track> = probe.subs.iter().filter(|s| is_text_sub(&s.codec)).collect();
    for (i, s) in subs.iter().enumerate() {
        let lang = track_lang(s);
        m.push_str(&format!("#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"sub\",NAME=\"{}\",{}DEFAULT=NO,AUTOSELECT=NO,URI=\"sub_{}.m3u8\"\n",
            track_name(s, &format!("Subtítulos {}", i + 1)),
            if lang.is_empty() { String::new() } else { format!("LANGUAGE=\"{lang}\",") },
            s.idx));
    }
    // subtítulos externos: un único "segmento" WebVTT que cubre toda la duración (desplazado si se empezó a mitad)
    let dur = (probe.duration - start).max(60.0) + 5.0;
    for (i, e) in ext.iter().enumerate() {
        let text = std::fs::read_to_string(&e.path).unwrap_or_default();
        let vtt = if start > 0.5 { to_vtt(&text, -start) } else { text };
        std::fs::write(dir.join(format!("ext_{i}.vtt")), vtt)?;
        std::fs::write(dir.join(format!("ext_{i}.m3u8")), format!("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:{:.3},\next_{i}.vtt\n#EXT-X-ENDLIST\n", dur.ceil() as u64, dur))?;
        m.push_str(&format!("#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"sub\",NAME=\"{}\",LANGUAGE=\"{}\",DEFAULT=NO,AUTOSELECT=NO,URI=\"ext_{i}.m3u8\"\n", e.label.replace('"', "'"), e.lang));
    }
    m.push_str(&format!("#EXT-X-STREAM-INF:BANDWIDTH=12000000,AUDIO=\"aud\"{}\nstream_0.m3u8\n",
        if subs.is_empty() && ext.is_empty() { "" } else { ",SUBTITLES=\"sub\"" }));
    std::fs::write(dir.join("index.m3u8"), m)
}

// ---------- subtítulos externos (OpenSubtitles.com / SubDL) ----------

/// Qué título se va a reproducir, para buscarle subtítulos fuera del archivo.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubHint { pub kind: String, pub tmdb_id: String, pub season: Option<u32>, pub episode: Option<u32>, #[serde(default)] pub lang: String }

#[derive(Clone, Debug)]
pub struct ExtSub { pub label: String, pub lang: String, pub path: PathBuf }

const OS_API: &str = "https://api.opensubtitles.com/api/v1";
const APP_UA: &str = "GuiaIPTV v1.0";

/// SRT (o VTT) → WebVTT, desplazando los tiempos `shift` segundos (negativo al empezar a mitad de película).
fn to_vtt(text: &str, shift: f64) -> String {
    let text = text.trim_start_matches('\u{feff}');
    let ts = |h: &str, m: &str, s: &str, ms: &str| -> f64 {
        h.parse::<f64>().unwrap_or(0.0) * 3600.0 + m.parse::<f64>().unwrap_or(0.0) * 60.0 + s.parse::<f64>().unwrap_or(0.0) + ms.parse::<f64>().unwrap_or(0.0) / 1000.0
    };
    let fmt = |t: f64| -> String { let t = t.max(0.0); format!("{:02}:{:02}:{:06.3}", (t / 3600.0) as u64, ((t % 3600.0) / 60.0) as u64, t % 60.0) };
    let mut out = String::from("WEBVTT\n\n");
    let mut block: Vec<String> = Vec::new();
    let flush = |block: &mut Vec<String>, out: &mut String| {
        if block.is_empty() { return; }
        // buscar la línea de tiempos dentro del bloque
        let ti = block.iter().position(|l| l.contains("-->"));
        if let Some(ti) = ti {
            let line = block[ti].replace(',', ".");
            let parts: Vec<&str> = line.split("-->").collect();
            if parts.len() == 2 {
                let parse = |p: &str| -> Option<f64> {
                    let p = p.trim().split_whitespace().next()?;
                    let segs: Vec<&str> = p.split(':').collect();
                    let (h, m, rest) = match segs.len() { 3 => (segs[0], segs[1], segs[2]), 2 => ("0", segs[0], segs[1]), _ => return None };
                    let (sec, ms) = rest.split_once('.').unwrap_or((rest, "0"));
                    Some(ts(h, m, sec, &format!("{:0<3}", ms)[..3]))
                };
                if let (Some(a), Some(b)) = (parse(parts[0]), parse(parts[1])) {
                    let (a, b) = (a + shift, b + shift);
                    if b > 0.0 {
                        let text: Vec<&str> = block[ti + 1..].iter().map(|l| l.as_str()).collect();
                        if !text.is_empty() {
                            out.push_str(&format!("{} --> {}\n{}\n\n", fmt(a), fmt(b), text.join("\n")));
                        }
                    }
                }
            }
        }
        block.clear();
    };
    for raw in text.lines() {
        let l = raw.trim_end_matches('\r');
        if l.trim().is_empty() { flush(&mut block, &mut out); } else if l.starts_with("WEBVTT") || l.starts_with("NOTE") { continue; } else { block.push(l.to_string()); }
    }
    flush(&mut block, &mut out);
    out
}

fn sub_cache_name(h: &SubHint, code: &str) -> String {
    format!("{}-{}-{}-{}-{}.vtt", h.kind, h.tmdb_id, h.season.unwrap_or(0), h.episode.unwrap_or(0), code)
}

fn looks_latino(s: &str) -> bool {
    let l = s.to_lowercase();
    l.contains("latino") || l.contains("latin") || l.contains("es-419") || l.contains("es_419") || l.contains("neutro") || l.contains("mexic") || l.contains("argent")
}

/// OpenSubtitles.com: devuelve (código, file_id, release) del mejor subtítulo por idioma pedido.
async fn os_search(cfg: &Config, h: &SubHint, langs: &str) -> Result<Vec<(String, i64, String)>, String> {
    let client = reqwest::Client::builder().user_agent(APP_UA).timeout(Duration::from_secs(25)).build().map_err(|e| e.to_string())?;
    let mut q = vec![("languages", langs.to_string()), ("order_by", "download_count".into()), ("order_direction", "desc".into())];
    if h.kind == "series" {
        q.push(("parent_tmdb_id", h.tmdb_id.clone()));
        if let Some(s) = h.season { q.push(("season_number", s.to_string())); }
        if let Some(e) = h.episode { q.push(("episode_number", e.to_string())); }
    } else { q.push(("tmdb_id", h.tmdb_id.clone())); }
    let res = client.get(format!("{OS_API}/subtitles")).query(&q).header("Api-Key", &cfg.os_key).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() { return Err(format!("OpenSubtitles HTTP {}", res.status().as_u16())); }
    let v: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    let mut all: Vec<(String, i64, String, i64)> = Vec::new(); // (lang, file_id, release, score)
    for d in v["data"].as_array().cloned().unwrap_or_default() {
        let a = &d["attributes"];
        let lang = json_str(&a["language"]).to_lowercase();
        let file_id = a["files"][0]["file_id"].as_i64().unwrap_or(0);
        if file_id == 0 { continue; }
        let mut score = a["download_count"].as_i64().unwrap_or(0);
        if a["from_trusted"].as_bool().unwrap_or(false) { score += 500; }
        if a["ai_translated"].as_bool().unwrap_or(false) || a["machine_translated"].as_bool().unwrap_or(false) { score -= 10_000; }
        let release = json_str(&a["release"]);
        if lang == "es" && looks_latino(&release) { score += 300; }
        all.push((lang, file_id, release, score));
    }
    all.sort_by(|a, b| b.3.cmp(&a.3));
    Ok(all.into_iter().map(|(l, f, r, _)| (l, f, r)).collect())
}

async fn os_download(cfg: &Config, file_id: i64) -> Result<String, String> {
    let client = reqwest::Client::builder().user_agent(APP_UA).timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let login: serde_json::Value = client.post(format!("{OS_API}/login")).header("Api-Key", &cfg.os_key)
        .json(&serde_json::json!({ "username": cfg.os_user, "password": cfg.os_pass })).send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let token = json_str(&login["token"]);
    if token.is_empty() { return Err(format!("OpenSubtitles: no se pudo iniciar sesión ({})", json_str(&login["message"]))); }
    let dl: serde_json::Value = client.post(format!("{OS_API}/download")).header("Api-Key", &cfg.os_key).bearer_auth(&token)
        .json(&serde_json::json!({ "file_id": file_id, "sub_format": "srt" })).send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let link = json_str(&dl["link"]);
    if link.is_empty() { return Err(format!("OpenSubtitles: {}", json_str(&dl["message"]))); }
    client.get(&link).send().await.map_err(|e| e.to_string())?.text().await.map_err(|e| e.to_string())
}

/// SubDL: busca subtítulos en español y devuelve (url zip, nombre) ordenados con los "latino" primero.
async fn subdl_search(cfg: &Config, h: &SubHint) -> Result<Vec<(String, String)>, String> {
    let client = reqwest::Client::builder().user_agent(APP_UA).timeout(Duration::from_secs(25)).build().map_err(|e| e.to_string())?;
    let mut q = vec![("api_key", cfg.subdl_key.clone()), ("tmdb_id", h.tmdb_id.clone()), ("languages", "ES".into()), ("subs_per_page", "30".into()),
                     ("type", if h.kind == "series" { "tv".into() } else { "movie".into() })];
    if let Some(s) = h.season { q.push(("season_number", s.to_string())); }
    if let Some(e) = h.episode { q.push(("episode_number", e.to_string())); }
    let v: serde_json::Value = client.get("https://api.subdl.com/api/v1/subtitles").query(&q).send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    if !v["status"].as_bool().unwrap_or(false) { return Err(format!("SubDL: {}", json_str(&v["error"]))); }
    let mut list: Vec<(String, String, i32)> = v["subtitles"].as_array().cloned().unwrap_or_default().iter().filter_map(|s| {
        let url = json_str(&s["url"]); if url.is_empty() { return None; }
        let name = format!("{} {}", json_str(&s["release_name"]), json_str(&s["name"]));
        let mut score = 0; if looks_latino(&name) { score += 10; } if s["hi"].as_bool().unwrap_or(false) { score -= 1; }
        if h.kind == "series" && s["full_season"].as_bool().unwrap_or(false) { score -= 5; }
        Some((url, name, score))
    }).collect();
    list.sort_by(|a, b| b.2.cmp(&a.2));
    Ok(list.into_iter().map(|(u, n, _)| (u, n)).collect())
}

async fn subdl_download(url: &str) -> Result<String, String> {
    let client = reqwest::Client::builder().user_agent(APP_UA).timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let bytes = client.get(format!("https://dl.subdl.com{url}")).send().await.map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    let bytes = bytes.to_vec();
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("zip: {e}"))?;
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
            let name = f.name().to_lowercase();
            if name.ends_with(".srt") || name.ends_with(".vtt") {
                let mut buf = Vec::new(); std::io::Read::read_to_end(&mut f, &mut buf).map_err(|e| e.to_string())?;
                return Ok(String::from_utf8_lossy(&buf).to_string());
            }
        }
        Err("El zip no contiene .srt".into())
    }).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsResult { pub subs: Vec<ExtSubUrl>, pub note: String }

/// Subtítulos externos en español para un título (se llama tras arrancar el vídeo, no antes).
/// `skip` > 0 descarta los primeros candidatos para probar otro cronometraje.
#[tauri::command]
async fn fetch_subs(app: AppHandle, sub: SubHint, skip: Option<u32>) -> Result<SubsResult, String> {
    let state = app.state::<AppState>();
    if sub.tmdb_id.is_empty() || sub.tmdb_id == "0" { return Ok(SubsResult { subs: vec![], note: "este título no tiene identificador TMDB".into() }); }
    let cfg = state.config.lock().unwrap().clone();
    let cache = state.config_path.parent().map(|d| d.join("subs")).unwrap_or_else(|| std::env::temp_dir().join("guia-iptv-subs"));
    let skip = skip.unwrap_or(0);
    let h = if skip > 0 { SubHint { tmdb_id: format!("{}~{}", sub.tmdb_id, skip), ..sub.clone() } } else { sub.clone() };
    let (found, note) = fetch_external_subs_n(&cfg, &sub, &h, &cache, skip as usize).await;
    let subs = found.into_iter().filter_map(|e| e.path.file_name().map(|f| ExtSubUrl { label: e.label, lang: e.lang, url: format!("http://127.0.0.1:{}/subs/{}", state.port, f.to_string_lossy()) })).collect();
    Ok(SubsResult { subs, note })
}

/// `h` es el título real (para buscar); `key` decide el nombre en caché (incluye el nº de candidato); `skip` salta candidatos.
async fn fetch_external_subs_n(cfg: &Config, h: &SubHint, key: &SubHint, cache: &Path, skip: usize) -> (Vec<ExtSub>, String) {
    let _ = std::fs::create_dir_all(cache);
    let mut out: Vec<ExtSub> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    if cfg.os_key.is_empty() && cfg.subdl_key.is_empty() { notes.push("sin OpenSubtitles ni SubDL configurados en ⚙︎".into()); }
    let label_of = |code: &str| if code == "ea" { "Español (Latino)" } else if code == "subdl-lat" { "Español (Latino · SubDL)" } else if code == "subdl" { "Español (SubDL)" } else { "Español" };
    // 1) caché
    for code in ["ea", "es", "subdl-lat", "subdl"] {
        let p = cache.join(sub_cache_name(key, code));
        if p.is_file() { out.push(ExtSub { label: label_of(code).into(), lang: "es".into(), path: p }); }
    }
    if out.iter().any(|s| s.label.contains("Latino")) { return (out, String::new()); }
    // 2) OpenSubtitles (ea = español latino, es = español)
    if !cfg.os_key.is_empty() && !cfg.os_user.is_empty() {
        match os_search(cfg, h, "ea,es").await {
            Ok(found) => {
                for code in ["ea", "es"] {
                    if out.iter().any(|s| s.path.ends_with(sub_cache_name(key, code))) { continue; }
                    if let Some((_, file_id, _)) = found.iter().filter(|(l, _, _)| l == code).nth(skip) {
                        match os_download(cfg, *file_id).await {
                            Ok(text) => { let p = cache.join(sub_cache_name(key, code)); if std::fs::write(&p, to_vtt(&text, 0.0)).is_ok() { out.push(ExtSub { label: label_of(code).into(), lang: "es".into(), path: p }); } }
                            Err(e) => notes.push(e),
                        }
                    }
                }
                if found.is_empty() { notes.push("OpenSubtitles: sin subtítulos en español para este título".into()); }
            }
            Err(e) => notes.push(e),
        }
    }
    if out.iter().any(|s| s.label.contains("Latino")) { return (out, String::new()); }
    // 3) SubDL (español genérico; se prefieren los marcados como latino)
    if !cfg.subdl_key.is_empty() {
        match subdl_search(cfg, h).await {
            Ok(list) => {
                if let Some((url, name)) = list.get(skip) {
                    let code = if looks_latino(name) { "subdl-lat" } else { "subdl" };
                    if !out.iter().any(|s| s.path.ends_with(sub_cache_name(key, code))) {
                        match subdl_download(url).await {
                            Ok(text) => { let p = cache.join(sub_cache_name(key, code)); if std::fs::write(&p, to_vtt(&text, 0.0)).is_ok() { out.push(ExtSub { label: label_of(code).into(), lang: "es".into(), path: p }); } }
                            Err(e) => notes.push(e),
                        }
                    }
                } else { notes.push("SubDL: sin subtítulos en español para este título".into()); }
            }
            Err(e) => notes.push(e),
        }
    }
    let note = if out.is_empty() { notes.join(" · ") } else { String::new() };
    (out, note)
}

/// Lanza ffmpeg remuxeando la URL a HLS fMP4 en `dir`. Devuelve el proceso y un buffer con su stderr.
/// Con `probe` (VOD) saca todas las pistas de audio como renditions y cada subtítulo de texto como WebVTT.
fn spawn_ffmpeg(ffmpeg: &Path, url: &str, dir: &Path, hvc1: bool, ua: &str, vod: bool, probe: Option<&Probe>, start: f64, ext: &[ExtSub]) -> Result<(Child, std::sync::Arc<Mutex<String>>), String> {
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // /bin/sh lanza ffmpeg en su propio grupo de procesos y lo mata si la app (pid) desaparece,
    // así nunca quedan ffmpeg huérfanos ocupando conexiones del proveedor.
    const WATCHDOG: &str = r#"app=$1; shift; "$@" & p=$!; while kill -0 "$app" 2>/dev/null && kill -0 "$p" 2>/dev/null; do sleep 1; done; kill "$p" 2>/dev/null; wait "$p""#;
    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c").arg(WATCHDOG).arg("sh").arg(std::process::id().to_string()).arg(ffmpeg);
    cmd.process_group(0);
    cmd.args(["-hide_banner", "-loglevel", "info", "-nostats", "-nostdin",
              "-user_agent", if ua.is_empty() { "Mozilla/5.0" } else { ua },
              "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
              "-fflags", "+genpts+discardcorrupt"]);
    // VOD: empezar en un punto concreto (p. ej. al cambiar de idioma se sigue donde se iba)
    if vod && start > 0.5 { cmd.arg("-ss").arg(format!("{start:.3}")); }
    cmd.args(["-i", url, "-dn"]);
    match probe.filter(|p| vod && !p.audio.is_empty()) {
        Some(p) => {
            // vídeo + todas las pistas de audio (AAC se copia; el resto se convierte a AAC estéreo)
            cmd.args(["-map", "0:v:0", "-c:v", "copy"]);
            if hvc1 { cmd.args(["-tag:v", "hvc1"]); }
            let mut vsm = String::from("v:0,agroup:aud");
            for (i, a) in p.audio.iter().enumerate() {
                cmd.arg("-map").arg(format!("0:a:{}", a.idx));
                if a.codec == "aac" && a.channels <= 2 {
                    cmd.arg(format!("-c:a:{i}")).arg("copy");
                } else {
                    cmd.arg(format!("-c:a:{i}")).arg("aac").arg(format!("-ac:a:{i}")).arg("2").arg(format!("-b:a:{i}")).arg("160k");
                }
                vsm.push_str(&format!(" a:{i},agroup:aud,name:a{}", a.idx));
            }
            cmd.args(["-sn", "-f", "hls", "-hls_time", "4", "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", "init_%v.mp4",
                      "-hls_list_size", "0", "-hls_playlist_type", "event", "-hls_flags", "independent_segments",
                      "-var_stream_map", &vsm, "-master_pl_name", "ffmpeg_master.m3u8", "-hls_segment_filename"])
               .arg(dir.join("seg_%v_%05d.m4s"))
               .arg(dir.join("stream_%v.m3u8"));
            // cada subtítulo de texto: WebVTT segmentado con su propia lista (misma conexión de entrada)
            for s in p.subs.iter().filter(|s| is_text_sub(&s.codec)) {
                let list = dir.join(format!("sub_{}.m3u8", s.idx));
                // lista vacía válida por si el reproductor la pide antes del primer diálogo
                let _ = std::fs::write(&list, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n");
                cmd.arg("-map").arg(format!("0:s:{}", s.idx))
                   .args(["-c:s", "webvtt", "-f", "segment", "-segment_time", "4", "-segment_format", "webvtt",
                          "-segment_list_type", "m3u8", "-segment_list_size", "0", "-segment_list"]).arg(&list)
                   .arg(dir.join(format!("sub_{}_%05d.vtt", s.idx)));
            }
            let _ = write_master(dir, p, ext, start);
        }
        None => {
            cmd.args(["-sn", "-c:v", "copy"]);
            if hvc1 { cmd.args(["-tag:v", "hvc1"]); }
            cmd.args(["-c:a", "aac", "-ac", "2", "-b:a", "160k", "-f", "hls", "-hls_time", "4",
                      "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", "init.mp4"]);
            if vod {
                // película/episodio: se conservan todos los segmentos para poder retroceder y avanzar
                cmd.args(["-hls_list_size", "0", "-hls_playlist_type", "event", "-hls_flags", "independent_segments"]);
            } else {
                cmd.args(["-hls_list_size", "10", "-hls_flags", "delete_segments+independent_segments"]);
            }
            cmd.args(["-hls_segment_filename"])
               .arg(dir.join("seg%05d.m4s"))
               .arg(dir.join("stream.m3u8"));
        }
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("No se pudo iniciar ffmpeg: {e}"))?;
    let log = std::sync::Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let log2 = log.clone();
        let log_path = dir.join("ffmpeg.log");
        std::thread::spawn(move || {
            use std::io::{BufRead, Write};
            let mut file = std::fs::File::create(&log_path).ok();
            for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
                if let Some(f) = file.as_mut() { let _ = writeln!(f, "{line}"); }
                let mut l = log2.lock().unwrap();
                l.push_str(&line); l.push('\n');
                if l.len() > 20_000 { let cut = l.len() - 10_000; l.drain(..cut); }
            }
        });
    }
    Ok((child, log))
}

fn friendly_ffmpeg_error(log: &str) -> String {
    let last = log.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("ffmpeg terminó sin producir vídeo").trim().to_string();
    if log.contains("403") {
        return "El proveedor rechazó la conexión (403). Suele ocurrir cuando otra app (por ejemplo IPTV Expert) está reproduciendo a la vez y el proveedor limita las conexiones simultáneas, o justo después de cerrar un canal. Cierra el otro reproductor, espera unos segundos y vuelve a intentarlo. Si persiste, cambia el User-Agent en ⚙︎ (algunos proveedores solo aceptan reproductores conocidos).".into();
    }
    if log.contains("401") { return "El proveedor devolvió 401: revisa usuario y contraseña en ⚙︎.".into(); }
    if log.contains("404") { return "El proveedor devolvió 404: este canal no está disponible ahora mismo.".into(); }
    format!("No se pudo abrir el stream: {last}")
}

/// Prepara el stream para el webview. HLS (.m3u8) se entrega directo; lo demás se remuxea
/// con ffmpeg a HLS local (vídeo copiado, audio a AAC) y se sirve desde 127.0.0.1.
/// Usa UNA sola conexión al proveedor: el códec se detecta leyendo la salida de ffmpeg y,
/// si es HEVC sin la etiqueta hvc1 que WebKit necesita, se relanza etiquetado.
#[tauri::command]
async fn start_stream(app: AppHandle, url: String, force_ffmpeg: bool, start: Option<f64>, sub: Option<SubHint>, slot: Option<u8>) -> Result<StreamInfo, String> {
    let start = start.unwrap_or(0.0).max(0.0);
    let slot = slot.unwrap_or(0).min(1);
    let state = app.state::<AppState>();
    stop_player(&state, slot);
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("La URL del canal no es http(s)".into());
    }
    let path_lc = url.split('?').next().unwrap_or("").to_lowercase();
    let is_hls = path_lc.ends_with(".m3u8") || url.contains("output=m3u8") || url.contains("output=hls");
    let vod = url.contains("/movie/") || url.contains("/series/");
    if is_hls && !force_ffmpeg {
        return Ok(StreamInfo { url, mode: "direct".into(), audios: 0, subs: 0, ext_subs: vec![], note: String::new() });
    }
    let ua = state.config.lock().unwrap().user_agent.clone();
    let ffmpeg_opt = find_ffmpeg();
    // VOD: sondear pistas para ofrecer todos los audios y subtítulos; sin pistas extra, el MP4 va directo
    let probe = match (&ffmpeg_opt, vod) {
        (Some(f), true) => {
            let cached = state.probe_cache.lock().unwrap().get(&url).cloned();
            match cached {
                Some(p) => Some(p),
                None => {
                    let (f, u, a) = (f.clone(), url.clone(), ua.clone());
                    let p = tokio::task::spawn_blocking(move || probe_tracks(&f, &u, &a)).await.ok().flatten();
                    if let Some(p) = &p { state.probe_cache.lock().unwrap().insert(url.clone(), p.clone()); }
                    p
                }
            }
        }
        _ => None,
    };
    let extra_tracks = probe.as_ref().map(|p| p.audio.len() > 1 || p.subs.iter().any(|s| is_text_sub(&s.codec))).unwrap_or(false);
    // MP4 directo solo sin ffmpeg: el webview no envía el User-Agent del proveedor y suele recibir 403,
    // y además así el VOD se comporta igual siempre (pistas, desplazamiento inicial)
    if path_lc.ends_with(".mp4") && ffmpeg_opt.is_none() {
        return Ok(StreamInfo { url, mode: "direct".into(), audios: 0, subs: 0, ext_subs: vec![], note: String::new() });
    }
    // subtítulos externos en español cuando el archivo no trae ninguno de texto en español
    // (siempre que se oiga en otro idioma, y también en español si faltan)
    let _ = &sub; // los subtítulos externos se piden aparte (fetch_subs) para no retrasar el arranque
    let ext: Vec<ExtSub> = Vec::new();
    let note = String::new();
    // MP4 con códecs que WebKit reproduce por sí mismo: se sirve el archivo tal cual por el proxy local
    // (barra de tiempo real y salto instantáneo); los subtítulos externos van como <track>.
    if vod && path_lc.ends_with(".mp4") && !force_ffmpeg {
        if let Some(p) = &probe {
            let video_ok = p.video == "h264" || (p.video == "hevc" && p.video_tag == "hvc1");
            let audio_ok = !p.audio.is_empty() && p.audio.iter().all(|a| matches!(a.codec.as_str(), "aac" | "mp3" | "ac3" | "eac3" | "alac"));
            if video_ok && audio_ok {
                let hls_dir = slot_dir(&state, slot);
                let _ = std::fs::remove_dir_all(&hls_dir); let _ = std::fs::create_dir_all(&hls_dir);
                let hex: String = url.bytes().map(|b| format!("{b:02x}")).collect();
                return Ok(StreamInfo { url: format!("http://127.0.0.1:{}/vod/{hex}", state.port), mode: "direct".into(),
                    audios: p.audio.len(), subs: 0, ext_subs: vec![], note });
            }
        }
    }
    let (n_audios, n_subs) = match (&probe, extra_tracks) {
        (Some(p), _) => (p.audio.len(), p.subs.iter().filter(|s| is_text_sub(&s.codec)).count() + ext.len()),
        _ => (0, 0),
    };
    let ffmpeg = ffmpeg_opt.ok_or("ffmpeg no está instalado. Instálalo con: brew install ffmpeg")?;
    let dir = slot_dir(&state, slot);
    let multi = probe.as_ref().map(|p| !p.audio.is_empty()).unwrap_or(false);
    // listas que deben tener ya un segmento antes de entregar la URL al reproductor
    // (la maestra referencia la de vídeo y la de cada audio: si falta una, WebKit falla)
    let playlists: Vec<PathBuf> = if multi {
        let mut v = vec![dir.join("stream_0.m3u8")];
        for a in &probe.as_ref().unwrap().audio { v.push(dir.join(format!("stream_a{}.m3u8", a.idx))); }
        v
    } else { vec![dir.join("stream.m3u8")] };
    let entry = if multi { "index.m3u8" } else { "stream.m3u8" };
    // pista por nombre del canal: "(HEVC)", "H265"…
    let mut hvc1 = {
        let store = state.store.lock().unwrap();
        store.channels.iter().find(|c| c.url == url)
            .map(|c| { let n = fold(&format!("{} {}", c.name, c.tvg_name)); n.contains("hevc") || n.contains("h265") || n.contains("h.265") })
            .unwrap_or(false)
    } || probe.as_ref().map(|p| p.video == "hevc").unwrap_or(false);
    let mut retried_403 = false;
    let mut attempts = 0;
    'outer: loop {
        attempts += 1;
        if attempts > 3 { return Err("No se pudo abrir el stream tras varios intentos".into()); }
        let (mut child, log) = spawn_ffmpeg(&ffmpeg, &url, &dir, hvc1, &ua, vod, probe.as_ref(), start, &ext)?;
        let started = std::time::Instant::now();
        loop {
            if let Ok(Some(_)) = child.try_wait() {
                tokio::time::sleep(Duration::from_millis(150)).await; // que el hilo termine de volcar stderr
                let text = log.lock().unwrap().clone();
                if text.contains("403") && !retried_403 {
                    retried_403 = true;
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    continue 'outer;
                }
                return Err(friendly_ffmpeg_error(&text));
            }
            let saw_hevc = !hvc1 && log.lock().unwrap().contains("Video: hevc");
            if saw_hevc {
                // relanzar con etiqueta hvc1 (una reconexión; esperar a que el proveedor libere la anterior)
                kill_tree(&mut child);
                hvc1 = true;
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue 'outer;
            }
            if playlists.iter().all(|p| std::fs::read_to_string(p).map(|t| t.contains(".m4s")).unwrap_or(false)) { break; }
            if started.elapsed() > Duration::from_secs(30) {
                kill_tree(&mut child);
                return Err("El stream no respondió a tiempo (30 s)".into());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        state.players.lock().unwrap().insert(slot, child);
        return Ok(StreamInfo { url: format!("http://127.0.0.1:{}/s{slot}/{}", state.port, entry), mode: "ffmpeg".into(), audios: n_audios, subs: n_subs, ext_subs: vec![], note: note.clone() });
    }
}

#[tauri::command]
fn stop_stream(state: State<'_, AppState>, slot: Option<u8>) {
    match slot {
        Some(s) => stop_player(&state, s),
        None => { stop_player(&state, 0); stop_player(&state, 1); }
    }
}

/// Título a medias en una plataforma de streaming, leído de su propia web (ventana de la app).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlatItem {
    pub title: String,
    /// ruta dentro de la plataforma ("/watch/8123…")
    pub path: String,
    pub image: String,
    /// 0-100
    pub progress: f64,
}

const PLATFORMS: &[(&str, &str, &str)] = &[
    ("netflix", "https://www.netflix.com", "Netflix"),
    ("disney", "https://www.disneyplus.com", "Disney+"),
    ("crunchyroll", "https://www.crunchyroll.com", "Crunchyroll"),
    ("prime", "https://www.primevideo.com", "Prime Video"),
    ("max", "https://play.max.com", "Max"),
];

/// Página de inicio de cada plataforma.
fn platform_home(label: &str) -> &'static str {
    match label { "netflix" => "/browse", "disney" => "/home", _ => "/" }
}

/// Script inyectado en las ventanas de las plataformas: lee la fila "Seguir viendo" de la página y la manda a la app
/// (`platform_report`) durante los primeros 40 s tras cada carga y cada vez que cambia la URL.
const PLATFORM_SCRIPT: &str = r#"
(function () {
  if (window.__guiaIptv) return; window.__guiaIptv = true;
  const host = location.hostname;
  const platform = /netflix/.test(host) ? "netflix" : /disneyplus/.test(host) ? "disney" : /crunchyroll/.test(host) ? "crunchyroll" : /primevideo|amazon/.test(host) ? "prime" : /max\.com/.test(host) ? "max" : "";
  if (!platform) return;
  const pct = (el) => { const m = (el && el.getAttribute("style") || "").match(/width:\s*([\d.]+)%/); return m ? parseFloat(m[1]) : 0; };
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  function scrapeNetflix() {
    // UI de Netflix (2026): filas <section data-uia="carousel-row-section-N"> con <h2>"Continuar viendo contenido de…";
    // tarjetas <a data-uia="progress-card" href="/browse?jbv=ID" aria-label="Título"> con <img> y, al lado,
    // span.progress-bar > span.progress-completed. La UI antigua usaba [data-list-context="continueWatching"].
    const secs = Array.from(document.querySelectorAll("section, [data-list-context]"));
    const sec = secs.find((r) => /continueWatching/i.test(r.getAttribute("data-list-context") || "")) ||
      secs.find((r) => /continuar viendo|continue watching|seguir viendo|reprendre/i.test(clean(r.querySelector("h2, h3, .row-header, .rowTitle")?.textContent)));
    if (!sec) return null;
    const out = [];
    sec.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      const m = href.match(/jbv=(\d+)/) || href.match(/\/watch\/(\d+)/); if (!m) return;
      const path = "/watch/" + m[1];
      const img = a.querySelector("img");
      const title = clean(a.getAttribute("aria-label") || img?.getAttribute("alt") || a.querySelector(".fallback-text")?.textContent);
      if (!title || out.some((o) => o.path === path)) return;
      const card = a.parentElement || a;
      const bar = card.querySelector(".progress-bar"), done = card.querySelector(".progress-completed");
      let progress = pct(done);
      if (!progress && bar && done && bar.offsetWidth) progress = Math.round((done.offsetWidth / bar.offsetWidth) * 100);
      out.push({ title, path, image: img?.currentSrc || img?.src || "", progress });
    });
    return out;
  }
  // Crunchyroll: fila [data-t="history"] con tarjetas [data-t^="episode-card"]: [data-t="series-title"],
  // [data-t="episode-title"], <img data-t="card-image"> (la primera lleva "blur=30": se quita) y
  // [data-t="progress-bar"] > .progress-bar__progress con width en %.
  function scrapeCrunchyroll() {
    const box = document.querySelector('[data-t="history"]');
    if (!box) return null;
    const out = [];
    box.querySelectorAll('[data-t^="episode-card"]').forEach((c) => {
      const a = c.querySelector('a[href*="/watch/"]'); if (!a) return;
      const path = (a.getAttribute("href") || "").replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      if (!path.startsWith("/watch/") || out.some((o) => o.path === path)) return;
      const series = clean(c.querySelector('[data-t="series-title"]')?.textContent);
      const ep = clean(c.querySelector('[data-t="episode-title"]')?.textContent);
      const title = [series, ep].filter(Boolean).join(" · ") || clean(a.getAttribute("aria-label"));
      if (!title) return;
      const imgs = c.querySelectorAll("img"); const img = imgs[imgs.length - 1];
      const image = (img?.currentSrc || img?.src || "").replace(/%2Cblur=\d+|,blur=\d+/g, "");
      const bar = c.querySelector('[data-t="progress-bar"] [class*="progress-bar__progress"], [class*="progress-bar__progress"]');
      let progress = pct(bar);
      if (!progress && bar && bar.parentElement && bar.parentElement.offsetWidth) progress = Math.round((bar.offsetWidth / bar.parentElement.offsetWidth) * 100);
      out.push({ title, path, image, progress });
    });
    return out.length ? out : null;
  }
  function scrapeGeneric() {
    const heads = Array.from(document.querySelectorAll("h2, h3, h4, [role=heading]"));
    const h = heads.find((e) => /seguir viendo|continue watching|continuar viendo|continuar|sigue viendo/i.test(clean(e.textContent)));
    if (!h) return null;
    let box = h; for (let i = 0; i < 6 && box && box.querySelectorAll("a[href]").length < 2; i++) box = box.parentElement;
    if (!box) return null;
    const out = [];
    box.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || ""; if (!/\/(video|play|watch|detail|browse\/entity|movies|series)\//i.test(href)) return;
      const path = href.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      const img = a.querySelector("img") || a.parentElement?.querySelector("img");
      const title = clean(a.getAttribute("aria-label") || img?.getAttribute("alt") || a.textContent);
      if (!title || out.some((o) => o.path === path)) return;
      const bar = (a.closest("[class]") || a).querySelector('[role=progressbar], [class*="progress"] > div');
      let progress = pct(bar);
      const pb = a.closest("div")?.querySelector("[role=progressbar]");
      if (!progress && pb) progress = parseFloat(pb.getAttribute("aria-valuenow") || "0") || 0;
      out.push({ title, path, image: img?.currentSrc || img?.src || "", progress });
    });
    return out;
  }
  let last = "";
  function tick() {
    try {
      const items = (platform === "netflix" ? scrapeNetflix() : platform === "crunchyroll" ? scrapeCrunchyroll() : scrapeGeneric());
      console.log("[guia-iptv]", platform, "rows:", document.querySelectorAll("section, [data-list-context]").length, "items:", items ? items.length : "sin fila", "ipc:", !!(window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke));
      if (!items || !items.length) return;
      const key = JSON.stringify(items.map((i) => i.path + ":" + Math.round(i.progress)));
      if (key === last) return; last = key;
      const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
      if (inv) inv("platform_report", { platform, items: items.slice(0, 30) }).then(() => console.log("[guia-iptv] enviado", items.length)).catch((e) => console.log("[guia-iptv] error", String(e)));
    } catch (e) {}
  }
  // Netflix pinta las filas al hacer scroll: si la fila existe pero está vacía y el usuario no ha hecho scroll,
  // se baja un instante hasta ella y se vuelve arriba
  let nudged = false;
  function nudge() {
    if (nudged || window.scrollY > 0) return;
    let row = null;
    if (platform === "crunchyroll") {
      // el contenedor [data-t="history"] solo existe cuando su encabezado entra en pantalla: se baja hasta el encabezado
      const hist = document.querySelector('[data-t="history"]');
      if (hist && hist.querySelector('a[href*="/watch/"]')) return;
      row = hist || Array.from(document.querySelectorAll("h2, h3")).find((e) => /continue watching|seguir viendo|continuar viendo/i.test(clean(e.textContent)));
    } else if (platform === "netflix") {
      row = Array.from(document.querySelectorAll("section")).find((r) => /continuar viendo|continue watching|seguir viendo/i.test(clean(r.querySelector("h2, h3")?.textContent)));
      if (row && row.querySelector('a[href*="/watch/"]')) return;
    }
    if (!row) return;
    nudged = true; row.scrollIntoView({ block: "center" });
    setTimeout(() => { tick(); window.scrollTo(0, 0); }, 2500);
  }
  let n = 0; const iv = setInterval(() => { tick(); if (n > 2) nudge(); if (++n > 20) clearInterval(iv); }, 2000);
  let href = location.href;
  setInterval(() => { if (location.href !== href) { href = location.href; last = ""; n = 0; } tick(); }, 5000);
})();
"#;

/// Rectángulo que ocupa el webview de una plataforma: toda la ventana principal menos la cabecera (`top`).
/// En macOS el webview principal queda desplazado hacia abajo la altura de la barra de título (su `position()`
/// dentro de la ventana), pero la posición de un webview hijo se mide desde el borde superior de la ventana: se
/// suma ese desplazamiento. Si no se puede leer, 28 px con barra de título y 0 en pantalla completa.
fn platform_bounds(app: &AppHandle, win: &tauri::Window, top: f64) -> Option<(tauri::LogicalPosition<f64>, tauri::LogicalSize<f64>)> {
    let scale = win.scale_factor().ok()?;
    let inner = win.inner_size().ok()?.to_logical::<f64>(scale);
    let main_y = app.get_webview("main").and_then(|w| w.position().ok()).map(|p| p.to_logical::<f64>(scale).y);
    let titlebar = match main_y { Some(y) if y > 0.0 => y, _ => if win.is_fullscreen().unwrap_or(false) { 0.0 } else { 28.0 } };
    if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[platform] inner={inner:?} main_webview_y={main_y:?} titlebar={titlebar} top={top}"); }
    Some((tauri::LogicalPosition::new(0.0, top + titlebar), tauri::LogicalSize::new(inner.width, (inner.height - titlebar - top).max(100.0))))
}

/// Recoloca el webview de plataforma visible (al cambiar el tamaño de la ventana o la cabecera).
fn platform_relayout(app: &AppHandle) {
    let state = app.state::<AppState>();
    let shown = state.platform_shown.lock().unwrap().clone();
    let Some((label, top)) = shown else { return };
    let (Some(win), Some(wv)) = (app.get_window("main"), app.get_webview(&label)) else { return };
    if let Some((pos, size)) = platform_bounds(app, &win, top) { let _ = wv.set_position(pos); let _ = wv.set_size(size); }
}

/// Muestra una plataforma de streaming (Netflix, Disney+…) DENTRO de la ventana principal, debajo de la
/// cabecera de la app, como webview hijo con el User-Agent de Safari (la web entrega su reproductor con
/// FairPlay). La sesión y las cookies persisten entre arranques. `path`: ruta a abrir ("/search?q=…",
/// "/watch/123"); sin ella, se queda donde estaba (o en la portada la primera vez). `top`: alto de la cabecera.
#[tauri::command]
async fn open_platform(app: AppHandle, name: String, path: Option<String>, top: Option<f64>) -> Result<(), String> {
    let (label, base, title) = PLATFORMS.iter().find(|p| p.0 == name).copied().ok_or("Plataforma desconocida")?;
    let win = app.get_window("main").ok_or("Sin ventana principal")?;
    let state = app.state::<AppState>();
    let top = top.unwrap_or_else(|| state.platform_shown.lock().unwrap().as_ref().map(|s| s.1).unwrap_or(60.0)).max(0.0);
    let path = path.filter(|p| p.starts_with('/') && !p.starts_with("//"));
    // las demás plataformas se ocultan (solo una visible)
    for (other, _, _) in PLATFORMS { if *other != label { if let Some(w) = app.get_webview(other) { let _ = w.hide(); } } }
    let (pos, size) = platform_bounds(&app, &win, top).ok_or("No se pudo medir la ventana")?;
    if let Some(wv) = app.get_webview(label) {
        if let Some(p) = path { wv.navigate(format!("{base}{p}").parse().map_err(|_| "URL inválida")?).map_err(|e| e.to_string())?; }
        wv.set_position(pos).map_err(|e| e.to_string())?;
        wv.set_size(size).map_err(|e| e.to_string())?;
        wv.show().map_err(|e| e.to_string())?;
        let _ = wv.set_focus();
        if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[platform] reposicionado top={top} pedido pos={pos:?} size={size:?} -> bounds={:?} scale={:?} inner={:?}", wv.bounds(), win.scale_factor(), win.inner_size()); }
    } else {
        let url: tauri::Url = format!("{base}{}", path.unwrap_or_else(|| platform_home(label).to_string())).parse().map_err(|_| "URL inválida")?;
        let ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
        let builder = tauri::webview::WebviewBuilder::new(label, tauri::WebviewUrl::External(url))
            .user_agent(ua)
            .initialization_script(PLATFORM_SCRIPT);
        let wv = win.add_child(builder, pos, size).map_err(|e| format!("No se pudo abrir {title}: {e}"))?;
        // el teclado (espacio, flechas) debe ir a la plataforma desde el primer momento, no a la interfaz de la app
        let _ = wv.set_focus();
        if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[platform] creado top={top} pedido pos={pos:?} size={size:?} -> bounds={:?} scale={:?} inner={:?}", wv.bounds(), win.scale_factor(), win.inner_size()); }
        // diagnóstico: con GUIA_DEBUG=1 en el entorno se abre el inspector web de la plataforma
        if std::env::var("GUIA_DEBUG").is_ok() { wv.open_devtools(); }
    }
    *state.platform_shown.lock().unwrap() = Some((label.to_string(), top));
    Ok(())
}

/// Oculta la plataforma visible (al cambiar de pestaña); la página sigue viva y vuelve donde estaba.
#[tauri::command]
fn platform_hide(app: AppHandle, state: State<'_, AppState>) {
    let shown = state.platform_shown.lock().unwrap().take();
    if let Some((label, _)) = shown { if let Some(w) = app.get_webview(&label) { let _ = w.hide(); } }
}

// ---------- Recordatorios ("Recordar" en programas futuros) ----------

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Reminder {
    /// "<url del canal>|<inicio ms>"
    pub id: String,
    pub channel_url: String,
    pub channel_name: String,
    pub logo: String,
    pub title: String,
    pub start: i64,
    pub stop: i64,
    /// ya se mostró el aviso de "empieza en 5 min"
    pub notified: bool,
}

fn save_reminders(state: &AppState) {
    let r = state.reminders.lock().unwrap();
    if let Some(dir) = state.reminders_path.parent() { let _ = std::fs::create_dir_all(dir); }
    let _ = std::fs::write(&state.reminders_path, serde_json::to_string(&*r).unwrap_or_default());
}

#[tauri::command]
fn reminders_list(state: State<'_, AppState>) -> Vec<Reminder> {
    let mut v = state.reminders.lock().unwrap().clone();
    v.sort_by_key(|r| r.start);
    v
}

/// Añade (o sustituye) un recordatorio; como mucho 200.
#[tauri::command]
fn reminders_set(state: State<'_, AppState>, app: AppHandle, mut item: Reminder) -> Vec<Reminder> {
    item.id = format!("{}|{}", item.channel_url, item.start);
    item.notified = false;
    {
        let mut r = state.reminders.lock().unwrap();
        r.retain(|x| x.id != item.id);
        r.push(item);
        r.sort_by_key(|x| x.start);
        r.truncate(200);
    }
    save_reminders(&state);
    let _ = app.emit("reminders-updated", ());
    state.reminders.lock().unwrap().clone()
}

#[tauri::command]
fn reminders_remove(state: State<'_, AppState>, app: AppHandle, id: String) -> Vec<Reminder> {
    state.reminders.lock().unwrap().retain(|x| x.id != id);
    save_reminders(&state);
    let _ = app.emit("reminders-updated", ());
    state.reminders.lock().unwrap().clone()
}

/// Aviso nativo de macOS con UNUserNotificationCenter: pide permiso la primera vez (diálogo del sistema) y
/// luego muestra el aviso. El plugin de Tauri usa NSUserNotificationCenter, que en macOS 26 ya no muestra nada.
#[cfg(target_os = "macos")]
fn mac_notify(title: &str, subtitle: &str, body: &str, image: Option<&Path>) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSArray, NSBundle, NSError, NSString, NSURL};
    use objc2_user_notifications::{UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationAttachment, UNNotificationRequest, UNNotificationSound, UNUserNotificationCenter};
    unsafe {
        if NSBundle::mainBundle().bundleIdentifier().is_none() { return Err("la app no se ejecuta como bundle".into()); }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        if !subtitle.is_empty() { content.setSubtitle(&NSString::from_str(subtitle)); }
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        // imagen (captura de la emisión o logo del canal): el sistema se queda con el archivo, por eso es una copia temporal
        if let Some(img) = image {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&img.to_string_lossy()));
            match UNNotificationAttachment::attachmentWithIdentifier_URL_options_error(&NSString::from_str("imagen"), &url, None) {
                Ok(att) => content.setAttachments(&NSArray::from_retained_slice(&[att])),
                Err(e) => { if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[aviso] adjunto rechazado: {e:?}"); } }
            }
        }
        let id = NSString::from_str(&format!("guia-iptv-{}", now_ms()));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
        let center2 = center.clone();
        let after_auth = RcBlock::new(move |granted: Bool, err: *mut NSError| {
            let debug = std::env::var("GUIA_DEBUG").is_ok();
            if debug { eprintln!("[aviso] autorización: granted={} err={}", granted.as_bool(), if err.is_null() { "no".to_string() } else { format!("{:?}", &*err) }); }
            if !granted.as_bool() { return; }
            let done = RcBlock::new(move |err: *mut NSError| { if debug { eprintln!("[aviso] añadido: err={}", if err.is_null() { "no".to_string() } else { format!("{:?}", &*err) }); } });
            center2.addNotificationRequest_withCompletionHandler(&request, Some(&done));
        });
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &after_auth);
    }
    Ok(())
}

/// Aviso del sistema: UNUserNotificationCenter en macOS (con subtítulo e imagen); el plugin de Tauri en el resto.
fn notify(app: &AppHandle, title: &str, subtitle: &str, body: &str, image: Option<&Path>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { let _ = app; return mac_notify(title, subtitle, body, image); }
    #[allow(unreachable_code)]
    {
        use tauri_plugin_notification::NotificationExt;
        let _ = image;
        app.notification().builder().title(title).body(format!("{subtitle}\n{body}")).show().map_err(|e| e.to_string())
    }
}

/// "HH:MM" en hora local.
fn fmt_hm(ms: i64) -> String {
    let t = (ms / 1000) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&t, &mut tm); }
    format!("{:02}:{:02}", tm.tm_hour, tm.tm_min)
}

/// Un fotograma de la emisión del canal (ffmpeg, máximo 12 s) como JPEG; None si no se consigue.
fn grab_frame(url: &str, ua: &str, out: &Path) -> Option<PathBuf> {
    let ffmpeg = find_ffmpeg()?;
    let mut child = Command::new(ffmpeg)
        .args(["-nostdin", "-loglevel", "error", "-y", "-user_agent", ua, "-i", url, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "3"])
        .arg(out).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok()?;
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(st)) => { return if st.success() && out.is_file() { Some(out.to_path_buf()) } else { None }; }
            Ok(None) if start.elapsed() > Duration::from_secs(12) => { let _ = child.kill(); let _ = child.wait(); return None; }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => return None,
        }
    }
}

/// Descarga el logo de un canal a un archivo temporal (png/jpg según el contenido).
fn fetch_logo(url: &str, ua: &str, base: &Path) -> Option<PathBuf> {
    if !(url.starts_with("http://") || url.starts_with("https://")) { return None; }
    let public = ["imgur.com", "wikimedia.org", "postimg.cc", "ibb.co", "fubo.tv", "cloudfront.net", "githubusercontent.com"].iter().any(|h| url.contains(h));
    let client = reqwest::blocking::Client::builder().user_agent(if public || ua.is_empty() { PLUTO_UA } else { ua }).timeout(Duration::from_secs(10)).build().ok()?;
    let bytes = client.get(url).send().ok()?.bytes().ok()?;
    let ext = match sniff_image_type(&bytes) { "image/png" => "png", "image/jpeg" => "jpg", "image/gif" => "gif", "image/webp" => "webp", _ => return None };
    let out = base.with_extension(ext);
    std::fs::write(&out, &bytes).ok()?;
    Some(out)
}

/// Cada 30 s: aviso nativo 5 min antes de empezar (una vez) y limpieza de los programas ya terminados.
fn check_reminders(app: &AppHandle) {
    let state = app.state::<AppState>();
    let now = now_ms();
    let mut to_notify: Vec<Reminder> = Vec::new();
    let mut changed = false;
    {
        let mut r = state.reminders.lock().unwrap();
        let before = r.len();
        r.retain(|x| x.stop > now - 60_000);
        changed |= r.len() != before;
        for x in r.iter_mut() {
            if !x.notified && x.start - now <= 5 * 60_000 && x.start > now - 10 * 60_000 { x.notified = true; changed = true; to_notify.push(x.clone()); }
        }
    }
    for x in to_notify {
        let mins = ((x.start - now) / 60_000).max(0);
        let when = format!("{} – {}", fmt_hm(x.start), fmt_hm(x.stop));
        let body = if mins > 0 { format!("Empieza en {mins} min · {when}") } else { format!("Ya ha empezado · {when}") };
        // también dentro de la app (si está en primer plano, macOS no muestra el aviso del sistema)
        let _ = app.emit("reminder-due", serde_json::json!({ "reminder": x, "body": format!("{} · {body}", x.channel_name) }));
        // el aviso del sistema lleva una captura de la emisión (o el logo del canal): se prepara aparte para no bloquear
        let (app2, ua, dir) = (app.clone(), state.config.lock().unwrap().user_agent.clone(), state.hls_dir.clone());
        // respaldo final: el logo de la cadena del canal (DAZN, Movistar+…) por si el del canal no existe
        let net_logo = { let st = state.store.lock().unwrap(); st.channels.iter().find(|c| c.url == x.channel_url).and_then(|c| network_logo(&c.network)).map(|s| s.to_string()).unwrap_or_default() };
        std::thread::spawn(move || {
            let _ = std::fs::create_dir_all(&dir);
            let base = dir.join(format!("aviso-{}.jpg", now_ms()));
            // dos intentos de captura (el proveedor a veces responde 503 un momento), luego el logo
            let image = grab_frame(&x.channel_url, &ua, &base).or_else(|| { std::thread::sleep(Duration::from_secs(2)); grab_frame(&x.channel_url, &ua, &base) }).or_else(|| fetch_logo(&x.logo, &ua, &base)).or_else(|| fetch_logo(&net_logo, &ua, &base));
            let r = notify(&app2, &x.title, &x.channel_name, &body, image.as_deref());
            if std::env::var("GUIA_DEBUG").is_ok() { eprintln!("[aviso] {} -> {:?} imagen={:?}", x.title, r, image); }
        });
    }
    if changed { save_reminders(&state); let _ = app.emit("reminders-updated", ()); }
}

/// Fotograma actual de un canal en directo (captura con ffmpeg, caché de 3 min) servido por el servidor local,
/// para usarlo de fondo en el hero de la portada.
#[tauri::command]
async fn channel_frame(app: AppHandle, key: usize) -> Result<String, String> {
    let state = app.state::<AppState>();
    let (url, ua, dir, port) = {
        let store = state.store.lock().unwrap();
        let ch = store.channels.get(key).ok_or("Canal no encontrado")?;
        (ch.url.clone(), state.config.lock().unwrap().user_agent.clone(), state.hls_dir.clone(), state.port)
    };
    let file = dir.join(format!("frame-{key}.jpg"));
    let age = std::fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok());
    if !matches!(age, Some(a) if a < Duration::from_secs(180)) {
        let _ = std::fs::create_dir_all(&dir);
        let (u, a, f) = (url, ua, file.clone());
        let got = tauri::async_runtime::spawn_blocking(move || grab_frame(&u, &a, &f)).await.map_err(|e| e.to_string())?;
        if got.is_none() { return Err("Sin captura".into()); }
    }
    let t = std::fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    Ok(format!("http://127.0.0.1:{port}/frame-{key}.jpg?t={t}"))
}

/// Ficha de un equipo en TheSportsDB (clave gratuita de pruebas): imágenes de fondo (fanart, estadio, banner).
#[tauri::command]
async fn sportsdb_team(app: AppHandle, name: String) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let key = format!("sdb:team:{}", fold(&name));
    if let Some((t, v)) = state.api_cache.lock().unwrap().get(&key) {
        if t.elapsed() < Duration::from_secs(24 * 3600) { return Ok(v.clone()); }
    }
    let q: String = name.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' || c == '\'' { c } else { ' ' }).collect();
    let url = format!("https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t={}", q.trim().replace(' ', "%20"));
    let v = http_json(&url, PLUTO_UA, 20).await.unwrap_or(serde_json::json!({ "teams": null }));
    state.api_cache.lock().unwrap().insert(key, (std::time::Instant::now(), v.clone()));
    Ok(v)
}

/// Lo llama el script inyectado en la ventana de una plataforma con su fila "Seguir viendo".
#[tauri::command]
fn platform_report(webview: tauri::Webview, state: State<'_, AppState>, app: AppHandle, platform: String, items: Vec<PlatItem>) -> Result<(), String> {
    // solo desde el webview de esa misma plataforma
    if webview.label() != platform || !PLATFORMS.iter().any(|p| p.0 == platform) { return Err("Webview no autorizado".into()); }
    let items: Vec<PlatItem> = items.into_iter().filter(|i| !i.title.is_empty() && i.path.starts_with('/')).take(30).collect();
    {
        let mut m = state.platforms.lock().unwrap();
        m.insert(platform.clone(), items);
        if let Some(dir) = state.platforms_path.parent() { let _ = std::fs::create_dir_all(dir); }
        let _ = std::fs::write(&state.platforms_path, serde_json::to_string(&*m).unwrap_or_default());
    }
    let _ = app.emit("platform-updated", platform);
    Ok(())
}

#[tauri::command]
fn platforms_list(state: State<'_, AppState>) -> HashMap<String, Vec<PlatItem>> {
    state.platforms.lock().unwrap().clone()
}

#[tauri::command]
fn open_external(url: String, app_name: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") { return Err("URL inválida".into()); }
    let allowed = ["VLC", "IINA", "mpv", "QuickTime Player"];
    let app_name = if allowed.contains(&app_name.as_str()) { app_name } else { "VLC".to_string() };
    Command::new("open").args(["-a", &app_name, &url]).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- arranque ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir());
            let config_path = config_dir.join("config.json");
            let config: Config = std::fs::read_to_string(&config_path).ok()
                .and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let vod_meta_path = config_dir.join("vod_meta.json");
            let vod_meta: HashMap<String, String> = std::fs::read_to_string(&vod_meta_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let favs_path = config_dir.join("favorites.json");
            let mut favs: Vec<FavList> = std::fs::read_to_string(&favs_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            if favs.is_empty() { favs.push(FavList { id: "favoritos".into(), name: "Favoritos".into(), items: Vec::new() }); }
            let reminders_path = config_dir.join("reminders.json");
            let reminders: Vec<Reminder> = std::fs::read_to_string(&reminders_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let platforms_path = config_dir.join("platforms.json");
            let platforms: HashMap<String, Vec<PlatItem>> = std::fs::read_to_string(&platforms_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let history_path = config_dir.join("history.json");
            let history: Vec<HistItem> = std::fs::read_to_string(&history_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            kill_stale_ffmpeg();
            let hls_dir = std::env::temp_dir().join("guia-iptv-hls");
            let _ = std::fs::create_dir_all(&hls_dir);
            let img_dir = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("images");
            let _ = std::fs::create_dir_all(&img_dir);
            let server_ua = std::sync::Arc::new(Mutex::new(config.user_agent.clone()));
            let subs_dir = config_dir.join("subs");
            let _ = std::fs::create_dir_all(&subs_dir);
            let port = start_hls_server(hls_dir.clone(), img_dir, subs_dir, server_ua.clone());
            let refresh = config.refresh_minutes.max(15);
            app.manage(AppState {
                store: Mutex::new(Store::default()),
                config: Mutex::new(config),
                loading: AtomicBool::new(false),
                players: Mutex::new(HashMap::new()),
                hls_dir, port, config_path,
                api_cache: Mutex::new(HashMap::new()),
                favs: Mutex::new(favs),
                favs_path,
                history: Mutex::new(history),
                history_path,
                vod_meta: Mutex::new(vod_meta),
                vod_meta_path,
                meta_running: AtomicBool::new(false),
                meta_progress: Mutex::new((0, 0)),
                meta_queue: Mutex::new(Vec::new()),
                probe_cache: Mutex::new(HashMap::new()),
                pluto: Mutex::new(None),
                platforms: Mutex::new(platforms),
                platforms_path,
                platform_shown: Mutex::new(None),
                reminders: Mutex::new(reminders),
                reminders_path,
                server_ua,
            });
            // recordatorios: comprobación cada 30 s (GUIA_NOTIFY_TEST=1 manda un aviso de prueba al arrancar)
            // GUIA_NOTIFY_TEST=1: recordatorio de prueba que vence en 4 min; el primer chequeo se retrasa 15 s para
            // poder dejar la app en segundo plano (macOS no muestra avisos del sistema a la app en primer plano)
            let test = std::env::var("GUIA_NOTIFY_TEST").is_ok();
            if test {
                let now = now_ms();
                let url = std::env::var("GUIA_NOTIFY_URL").unwrap_or_default();
                let logo = std::env::var("GUIA_NOTIFY_LOGO").unwrap_or_default();
                app.state::<AppState>().reminders.lock().unwrap().push(Reminder { id: format!("test|{now}"), channel_url: url, channel_name: "Canal de prueba".into(), logo, title: "Aviso de prueba de Guía IPTV".into(), start: now + 4 * 60_000, stop: now + 5 * 60_000, notified: false });
            }
            {
                let h = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if test { tokio::time::sleep(Duration::from_secs(15)).await; }
                    loop { check_reminders(&h); tokio::time::sleep(Duration::from_secs(30)).await; }
                });
            }
            // el webview de Netflix/Disney+ sigue el tamaño de la ventana
            if let Some(main) = app.get_webview_window("main") {
                let h = app.handle().clone();
                main.on_window_event(move |e| { if let tauri::WindowEvent::Resized(_) = e { platform_relayout(&h); } });
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = do_reload(handle.clone()).await;
                loop {
                    tokio::time::sleep(Duration::from_secs(refresh * 60)).await;
                    let _ = do_reload(handle.clone()).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status, set_config, reload, get_groups, search_now, search_later,
            get_channel, categories_now, get_grid, get_facets_filtered, start_stream, stop_stream, open_external, open_platform, platform_hide, platform_report, platforms_list, reminders_list, reminders_set, reminders_remove, channel_frame, sportsdb_team,
            vod_categories, vod_list, vod_info, vod_url, vod_meta_progress, fetch_subs, tmdb,
            fav_lists, fav_create, fav_rename, fav_delete, fav_set, person_photo, espn,
            history_list, history_set, history_remove, channel_by_url, sports_events
        ])
        .build(tauri::generate_context!())
        .expect("error al iniciar Guía IPTV")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                { let st = app.state::<AppState>(); stop_player(&st, 0); stop_player(&st, 1); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::to_vtt;
    #[test]
    fn srt_a_vtt_con_desplazamiento() {
        let srt = "\u{feff}1\r\n00:00:01,500 --> 00:00:03,000\r\nHola\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,250\r\n<i>Adiós</i>\r\nsegunda línea\r\n";
        let v = to_vtt(srt, 0.0);
        assert!(v.starts_with("WEBVTT\n\n"));
        assert!(v.contains("00:00:01.500 --> 00:00:03.000\nHola\n"));
        assert!(v.contains("00:01:00.000 --> 00:01:02.250\n<i>Adiós</i>\nsegunda línea\n"));
        // empezando en el segundo 30: el primer cue desaparece, el segundo se adelanta 30 s
        let v = to_vtt(srt, -30.0);
        assert!(!v.contains("Hola"));
        assert!(v.contains("00:00:30.000 --> 00:00:32.250"));
        // un VTT ya convertido pasa tal cual
        let v2 = to_vtt(&v, 0.0);
        assert!(v2.contains("00:00:30.000 --> 00:00:32.250"));
    }
}
