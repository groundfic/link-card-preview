'use strict';

const { Plugin, MarkdownView, Menu, Notice, requestUrl, editorLivePreviewField, Platform, PluginSettingTab, Setting } = require('obsidian');

/* CodeMirror 6（Live Preview 用）。防禦性載入：失敗時編輯模式不渲染卡片，
   但 Reading Mode 與 Canvas 完全不受影響 */
let cm = null;
try {
  cm = {
    view: require('@codemirror/view'),
    state: require('@codemirror/state'),
  };
} catch (e) {
  console.log('[LCP] CodeMirror modules unavailable, Live Preview cards disabled');
}

/* ============ i18n ============
   規則（與 Gallery Navigator 一致）：
   - 程式裡一律寫英文原文：t('Clean this link')。英文＝key 本身 → 永遠不會漏翻壞掉。
   - 語言跟隨 Obsidian 介面語言（localStorage 'language'；null = en）。
   - 目前只維護 zh-TW 字典；要加語言＝加一個字典 + LANGS 一個 entry。 */

function lcpLang() {
  try { return window.localStorage.getItem('language') || 'en'; } catch (e) { return 'en'; }
}

const ZH_TW = {
  // ── 卡片與既有功能 ──
  'Open link': '開啟連結',
  'Edit URL': '編輯網址',
  'Clear link card cache': '清除連結卡片快取',
  'Link Card Preview: cache cleared': 'Link Card Preview：快取已清除',
  'Link Card Preview: moved {{n}} images from data.json to images/':
    'Link Card Preview：已把 {{n}} 張圖從 data.json 搬到 images/',
  'YouTube display setting changed. Reopen the canvas to apply it.':
    'YouTube 顯示方式已變更，重新開啟 Canvas 才會套用。',
  'Auto-insert Threads post text': '貼上 Threads 連結時自動插入貼文文字',
  'When pasting a Threads link in the editor, fetch the post text and insert it on the line below the link.':
    '在編輯器貼上 Threads 連結時，抓取貼文文字並插入到連結的下一行。',
  'Embed YouTube in Canvas': '在 Canvas 保留 YouTube 原生嵌入',
  'Keep the native embedded player for YouTube links on Canvas instead of showing a link card. Other links are unaffected.':
    'Canvas 上的 YouTube 連結保留原生播放器，不轉成連結卡片。其他連結不受影響。',

  // ── 淨化連結 ──
  'Clean links': '淨化連結',
  'Enable clean links': '啟用淨化連結',
  'Strips tracking parameters (utm_*, xmt, slof, fbclid, igsh, gclid…) from URLs. Everything else in the query string is kept, so functional parameters like YouTube\'s ?v= are never touched.':
    '把網址中的追蹤參數（utm_*、xmt、slof、fbclid、igsh、gclid…）拿掉，其餘 query 參數原樣保留，所以像 YouTube 的 ?v= 這種必要參數絕不會被誤刪。',
  'Clean links on paste': '貼上時自動淨化',
  'Strips tracking parameters the moment you paste, so they never enter the note. Pasting rich content copied from a web page is left alone.':
    '網址在貼進筆記的當下就已經去掉追蹤參數，不必事後再淨化。從網頁複製的排版內容不受影響（仍照常轉成 Markdown）。',
  'Restore Threads / Instagram share links': '還原 Threads / Instagram 分享連結',
  'Share links like threads.com/share/XXXX hide the tracking code in the path, so it can only be removed by asking the site for the real post URL. This is the only part of clean links that uses the network.':
    'threads.com/share/XXXX 這類分享連結把追蹤碼藏在路徑裡，砍 query 參數完全無效，只能連網問出原始的貼文網址。這是「淨化連結」唯一會用到網路的部分。',
  'Extra parameters to remove': '額外要刪除的參數',
  'Comma separated. Added to the built-in blacklist, e.g. my_ref, src_id':
    '用逗號分隔，會加進內建黑名單，例如：my_ref, src_id',
  'Parameters to always keep': '永遠保留的參數',
  'Comma separated. Never removed, even if blacklisted. Wins over everything else.':
    '用逗號分隔。列在這裡的參數絕不刪除，優先權最高。',

  // ── 選單 ──
  'Clean this link': '淨化這個連結',
  'Copy cleaned link': '複製淨化後的連結',
  'Copied cleaned link': '已複製淨化後的連結',
  'Restore original URL': '還原成原始網址',
  'Restore original URL (needs network)': '還原成原始網址（需連線）',
  'Clean links in selection ({{n}})': '淨化選取範圍的連結（{{n}}）',
  'Clean all links in this note ({{n}})': '淨化整篇筆記的連結（{{n}}）',
  'Restore all share links in this note ({{n}})': '還原整篇的分享連結（{{n}}）',

  // ── 指令 ──
  'Clean tracking links in this note': '淨化整篇筆記的追蹤連結',
  'Restore share links in this note': '還原整篇筆記的分享連結',

  // ── 通知 ──
  'Cleaned {{n}} link': '已淨化 {{n}} 條連結',
  'Cleaned {{n}} links': '已淨化 {{n}} 條連結',
  'Cleaned {{n}} link on paste': '貼上時已淨化 {{n}} 條連結',
  'Cleaned {{n}} links on paste': '貼上時已淨化 {{n}} 條連結',
  'Restored {{n}} share link': '已還原 {{n}} 條分享連結',
  'Restored {{n}} share links': '已還原 {{n}} 條分享連結',
  'No tracking parameters found': '沒有找到追蹤參數',
  'No share links found': '沒有找到分享連結',
  'Could not resolve this share link': '無法還原這條分享連結（可能離線或已失效）',
  'Could not locate the source note': '找不到這張卡片的來源筆記',
  'Clean failed: {{msg}}': '淨化失敗：{{msg}}',
};

const LANGS = { 'zh-TW': ZH_TW, zh: ZH_TW, 'zh-cn': ZH_TW };

// t('key') / t('Cleaned {{n}} link(s)', { n: 2 }) → 目前語言字串；查無翻譯回傳英文原文
function t(key, vars) {
  const lang = lcpLang();
  const dict = LANGS[lang] || (/^zh/i.test(lang) ? ZH_TW : null);
  let out = (dict && dict[key]) || key;
  if (vars) for (const k of Object.keys(vars)) out = out.split('{{' + k + '}}').join(String(vars[k]));
  return out;
}

/** 單複數：英文要 "1 link" / "2 links"，中文兩個 key 指到同一句話，不受影響 */
function tn(n, one, many) { return t(n === 1 ? one : many, { n }); }

/* ============ 常數 ============ */

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const BOT_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
/* 第三段退路：DataDome / PerimeterX 之類的防機器人服務（Etsy、部分電商）會對
   桌機 UA 和 facebookexternalhit 都回 403 擋掉，卻放行聊天軟體的連結展開機器人。
   實測 Etsy：Desktop 403、facebookexternalhit 403、Slackbot 200 且 og 標籤齊全。
   選 Slackbot 是因為它的用途就是「展開連結預覽」，與本外掛做的事情一致。 */
const PREVIEW_BOT_UA = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';
const META_TTL = 7 * 24 * 60 * 60 * 1000;
const FAIL_TTL = 15 * 60 * 1000; // 抓取失敗的結果只快取 15 分鐘，換裝置開啟時可自動重試
const MAX_CACHE_ENTRIES = 500; // 快取項目上限，超過時淘汰最舊的
const MAX_IMAGE_BYTES = 300 * 1024;
const MAX_REDIRECTS = 4;          // 手動跟隨 3xx 的上限，避免導向迴圈
const DOWNSCALE_WIDTH = 640;

/* ============ 圖片倉庫（v1.5：圖片不再塞 data.json） ============
   舊版把 base64 圖直接存進 data.json → 27MB，而且每次 save() 都要重寫整份，
   在 iCloud vault 上等於每看一個新連結就同步 27MB。
   現在改成：圖片寫成外掛資料夾裡的獨立檔案，data.json 只留檔名（meta.img）。 */

const IMG_SUBDIR = 'images';

/** data URI → { bytes, ext }；解析失敗回 null */
function dataUriToBytes(dataUri) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUri || '');
  if (!m) return null;
  const mime = m[1] || 'image/jpeg';
  const ext = (mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
  try {
    const bin = atob(m[3]);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return { bytes: buf.buffer, ext };
  } catch (e) { return null; }
}

/** 網址 → 穩定檔名（同一個連結永遠對到同一個檔，換圖會直接覆蓋） */
function urlHash(url) {
  let h = 0;
  const s = String(url);
  for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
  return (h >>> 0).toString(36) + '_' + s.length.toString(36);
}

/** 把 data URI 寫成檔案，回傳檔名（失敗回空字串） */
async function writeImageFile(pageUrl, dataUri) {
  const a = state.adapter;
  if (!a || !state.imgDir) return '';
  const parsed = dataUriToBytes(dataUri);
  if (!parsed) return '';
  const fname = urlHash(pageUrl) + '.' + parsed.ext;
  try {
    if (!(await a.exists(state.imgDir))) await a.mkdir(state.imgDir);
    await a.writeBinary(state.imgDir + '/' + fname, parsed.bytes);
    return fname;
  } catch (e) { return ''; }
}

/** 檔名 → 可直接餵給 <img>/CSS 的 app:// 網址 */
function imgResource(fname) {
  if (!fname || !state.adapter || !state.imgDir) return '';
  try { return state.adapter.getResourcePath(state.imgDir + '/' + fname); } catch (e) { return ''; }
}

/** 刪掉某筆快取對應的圖片檔（淘汰／清快取時用） */
async function removeImageFile(fname) {
  const a = state.adapter;
  if (!a || !fname || !state.imgDir) return;
  try { if (await a.exists(state.imgDir + '/' + fname)) await a.remove(state.imgDir + '/' + fname); } catch (e) {}
}

/** 這筆快取有沒有本地圖（新版檔案 or 舊版 base64 都算） */
function hasLocalImage(meta) {
  return !!(meta && (meta.img || meta.imageData));
}

/** 取得本地圖的可用來源（新版走檔案；舊版 base64 仍可直接用，之後會被遷移掉） */
function localImageSrc(meta) {
  if (!meta) return '';
  if (meta.img) return imgResource(meta.img);
  return meta.imageData || '';
}

const DEFAULT_SETTINGS = {
  threadsPasteInsert: true, // 貼上 Threads 連結時自動插入貼文文字
  youtubeCanvasEmbed: false, // Canvas 中 YouTube 連結：false=卡片預覽，true=保留原生嵌入
  cleanLinks: true,         // 淨化連結總開關
  cleanOnPaste: true,       // 貼上當下就把追蹤參數拿掉
  expandShareLinks: true,   // 把 /share/ 分享連結還原成原始貼文網址（唯一需要連網的部分）
  cleanExtra: '',           // 使用者自訂：額外要刪的參數名
  cleanKeep: '',            // 使用者自訂：永遠保留的參數名
};

/* Apple 風格設定 */
const SHOW_DESCRIPTION = false;   // Apple 卡片不顯示描述；想要回來改 true 即可
const LARGE_MIN_WIDTH = 320;      // 圖片寬度達此值且非直向 → 大卡版型

const EXTLINK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

const PENCIL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>';

const THREADS_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z"/></svg>';

const GLOBE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zm-.354 14.933A7 7 0 0 1 1.02 8.73h2.49c.08 1.7.46 3.2 1.02 4.34a6.97 6.97 0 0 1-2.884 1.863zM1.02 7.27A7 7 0 0 1 7.646 1.07v2.07c-1.52.18-2.82 2.1-3.14 4.13H1.02zm6.626 7.663V12.5c1.18-.13 2.22-1.54 2.62-3.5H7.646zm0-3.933V7.27h2.62c-.4-1.96-1.44-3.37-2.62-3.5V5.5zm1.354-6.933A7 7 0 0 1 14.98 7.27h-2.49c-.08-1.7-.46-3.2-1.02-4.34a6.97 6.97 0 0 1 2.884-1.863zM8.354 1.07A7 7 0 0 1 14.98 8.73h-2.49c-.32-2.03-1.62-3.95-4.136-4.13V1.07zm-2.626 12.93v2.433a6.97 6.97 0 0 1-2.884-1.863c.56-1.14.94-2.64 1.02-4.34h2.49c-.4 1.96-1.44 3.37-2.62 3.5z"/></svg>';

/* ============ 共享狀態 ============ */

const state = {
  cache: {},
  save: () => {},
};

/* ============ 淨化連結 ============
   把網址裡的追蹤參數（utm_*、xmt、slof、fbclid、igsh、gclid…）拿掉，
   其餘 query 原封不動保留。

   策略：黑名單制
     • CLEAN_EXACT  —— 已知的追蹤參數名（全站適用）
     • CLEAN_PREFIX —— 以某前綴開頭者全刪（utm_、pd_rd_、_hs…）
     • CLEAN_HOST_EXTRA —— 名稱太通用、只在特定網域才算追蹤碼的
                           （x.com 的 s/t、YouTube 的 si…），
                           這樣才不會誤刪 YouTube 的 ?v=、?t=
     • 使用者可在設定頁自訂「額外要刪」與「永不刪」

   刻意不經過 new URL()：直接切 `?` 與 `#`，保留原始編碼，
   避免 URL 正規化把使用者原本的網址改得面目全非。 */

const CLEAN_EXACT = new Set([
  // Meta：Threads / Instagram / Facebook
  'xmt', 'slof', 'igsh', 'igshid', 'fbclid', 'mibextid', 'rdid', 'ig_rid',
  'share_url', 'shid', 'fb_action_ids', 'fb_action_types', 'fb_source',
  // Google / DoubleClick / Ads
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'gad_source', 'gad', 'srsltid',
  'ved', 'usg', 'sca_esv', 'sourceid',
  // 其他廣告平台
  'msclkid', 'twclid', 'ttclid', 'li_fat_id', 'epik', 'yclid', 'rb_clickid',
  'irclickid', 'cjevent', 'awc',
  // EDM / CRM
  'mc_cid', 'mc_eid', 'ml_subscriber', 'ml_subscriber_hash', 'vgo_ee',
  'hsCtaTracking', 'elqTrackId', 'elqTrack', 'sc_campaign', 'sc_channel',
  'sc_content', 'sc_medium', 'sc_outcome', 'sc_geo', 'sc_country',
  // 分析 / 站內來源標記
  '_ga', '_gl', '_openstat', 'icid', 'trk', 'trkCampaign', 'cmpid', 'cid_source',
  'ito', 'ncid', 'oicd', 'spReportId', 'wtmc', 'wt_mc', 'ref_source', 'ref_src',
  'ref_url', 'referrer', 'campaign_id', 'campaignid', 'adgroupid', 'adid',
  'share_id', 'share_source', 'share_medium', 'share_plat', 'share_tag',
  'from_source', 'from_spmid', 'is_from_webapp', 'sender_device', 'sender_web_id',
  'u_code', 'preview_pb', 'spm_id_from', 'vd_source', 'bbid',
  // Amazon
  'pd_rd_w', 'pd_rd_r', 'pd_rd_wg', 'pf_rd_p', 'pf_rd_r', 'linkCode',
  'creativeASIN', 'ascsubtag', 'psc',
]);

const CLEAN_PREFIX = [
  'utm_',      // Google Analytics 家族
  'pk_', 'mtm_', 'piwik_', 'matomo_',
  'stm_', 'vero_', 'oly_', 'hsa_', '_hs',
  'pd_rd_', 'pf_rd_',
  'at_', 'wickedid',
];

/* s / t / si / ref 在別的站可能是必要參數，不能全站砍 */
const CLEAN_HOST_EXTRA = [
  { test: /(^|\.)(x\.com|twitter\.com|t\.co)$/i,          names: ['s', 't', 'cxt'] },
  { test: /(^|\.)(youtube\.com|youtu\.be|music\.youtube\.com)$/i, names: ['si', 'pp', 'feature', 'ab_channel'] },
  { test: /(^|\.)(spotify\.com|spoti\.fi)$/i,             names: ['si', 'nd', 'context'] },
  { test: /(^|\.)(amazon\.[a-z.]+|amzn\.to)$/i,           names: ['ref', 'ref_', 'tag', 'th', 'creative'] },
  { test: /(^|\.)(tiktok\.com)$/i,                        names: ['_r', '_t', 'refer', 'checksum'] },
  { test: /(^|\.)(bilibili\.com|b23\.tv)$/i,              names: ['spm_id_from', 'from', 'seid', 'buvid'] },
  { test: /(^|\.)(medium\.com)$/i,                        names: ['source', 'sk'] },
  { test: /(^|\.)(reddit\.com|redd\.it)$/i,               names: ['share_id', 'utm_name', 'rdt'] },
  { test: /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/i,         names: ['nic_v', 'nic_v1', 'sender'] },
  { test: /(^|\.)(shopee\.[a-z.]+|xiaohongshu\.com|xhslink\.com)$/i, names: ['xptdk', 'app_platform', 'apptime', 'share_from'] },
];

/* 整個跳過不動：本機／內網，以及 CDN 圖床
   （那些 query 是簽章 _nc_oh、oe、Expires…，刪一個圖就掛掉） */
const CLEAN_SKIP_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$|(^|\.)(fbcdn\.net|cdninstagram\.com|akamaized\.net|cloudfront\.net|licdn\.com|twimg\.com|pinimg\.com|ggpht\.com|googleusercontent\.com|blob\.core\.windows\.net|amazonaws\.com)$/i;

/* 抓網址：不含空白與明顯的 markdown 邊界字元；尾端標點另外修掉 */
const CLEAN_URL_RE = /https?:\/\/[^\s<>"'`\\|]+/gi;

function cleanSettings() {
  return (state.plugin && state.plugin.settings) || {};
}

function cleanSplitList(s) {
  return String(s || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
}

function cleanHostOf(raw) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(raw);
  if (!m) return '';
  return m[1].replace(/^[^@]*@/, '').replace(/:\d+$/, '').toLowerCase();
}

function cleanOpt() {
  const s = cleanSettings();
  return {
    extra: new Set(cleanSplitList(s.cleanExtra).map((x) => x.toLowerCase())),
    keep: new Set(cleanSplitList(s.cleanKeep).map((x) => x.toLowerCase())),
  };
}

function isTrackingParam(name, opt, hostNames) {
  const n = String(name || '');
  const low = n.toLowerCase();
  if (!low) return false;
  if (opt.keep.has(low)) return false;              // 使用者指定永不刪，優先權最高
  if (opt.extra.has(low)) return true;              // 使用者指定額外刪
  if (CLEAN_EXACT.has(n) || CLEAN_EXACT.has(low)) return true;
  if (CLEAN_PREFIX.some((p) => low.startsWith(p))) return true;
  if (hostNames.has(low)) return true;
  return false;
}

/** 淨化單一網址。沒東西可刪就原樣回傳（=== 相同代表無變動）。 */
function cleanUrl(raw, opt) {
  const o = opt || cleanOpt();
  const qIdx = raw.indexOf('?');
  if (qIdx < 0) return raw;

  const host = cleanHostOf(raw);
  if (!host || CLEAN_SKIP_HOST.test(host)) return raw;

  const hostNames = new Set();
  for (const r of CLEAN_HOST_EXTRA) {
    if (r.test.test(host)) r.names.forEach((x) => hostNames.add(x.toLowerCase()));
  }

  const hashIdx = raw.indexOf('#', qIdx);
  const base = raw.slice(0, qIdx);
  const query = raw.slice(qIdx + 1, hashIdx < 0 ? undefined : hashIdx);
  const hash = hashIdx < 0 ? '' : raw.slice(hashIdx);

  const parts = query.split('&').filter((p) => p !== '');
  const kept = parts.filter((p) => !isTrackingParam(p.split('=')[0], o, hostNames));
  if (kept.length === parts.length) return raw;

  return base + (kept.length ? '?' + kept.join('&') : '') + hash;
}

/** 把網址尾端誤抓進來的標點切掉，回傳 [網址, 尾巴] */
function splitUrlTrailing(u) {
  let tail = '';
  for (;;) {
    const last = u.charAt(u.length - 1);
    if (!last) break;
    if ('.,;:!?、。，；：！？'.indexOf(last) >= 0) { tail = last + tail; u = u.slice(0, -1); continue; }
    // 括號不成對時才把 ) 當尾巴（保住維基百科那種網址內含括號的情況）
    if (last === ')' && (u.split('(').length - 1) < (u.split(')').length - 1)) { tail = last + tail; u = u.slice(0, -1); continue; }
    if (']}>」』】〉》'.indexOf(last) >= 0) { tail = last + tail; u = u.slice(0, -1); continue; }
    break;
  }
  return [u, tail];
}

/** 淨化一段文字裡的所有網址 → { text, count } */
function cleanText(text, opt) {
  const o = opt || cleanOpt();
  let count = 0;
  const out = String(text).replace(CLEAN_URL_RE, (m) => {
    const [url, tail] = splitUrlTrailing(m);
    const cleaned = cleanUrl(url, o);
    if (cleaned !== url) count++;
    return cleaned + tail;
  });
  return { text: out, count };
}

/* ---- 分享連結還原（唯一需要連網的部分） ----
   Threads / IG 的分享連結：
       https://www.threads.com/share/BAUTjlwYmA/
     → https://www.threads.com/@cwc1234567/post/DbXureED7MC
   追蹤碼藏在「路徑」而不是 query，砍參數對它完全無效。
   而且它不走 HTTP 轉址（直接回 200），正式網址藏在 HTML 的
   <link rel="canonical"> / og:url / al:android:url 裡。 */

const SHARE_URL_RE = /^https?:\/\/(?:www\.)?(?:threads\.(?:com|net)|instagram\.com|instagr\.am)\/share\/[^\s?#]+/i;
/* 還原結果必須長得像一則真正的貼文，避免被登入頁 / 錯誤頁的 canonical 騙走 */
const POST_URL_RE = /^https?:\/\/(?:www\.)?(?:threads\.(?:com|net)|instagram\.com|instagr\.am)\/(@[^/]+\/post\/|p\/|reel\/|tv\/)[^\s?#]+/i;

/* 分享連結 → 原始網址。記憶體快取，重開 Obsidian 就清空。 */
const shareUrlCache = new Map();

function isShareUrl(u) { return SHARE_URL_RE.test(u); }

/** 找出一段文字裡所有的分享連結（去重） */
function findShareUrls(text) {
  const out = [];
  const seen = new Set();
  String(text).replace(CLEAN_URL_RE, (m) => {
    const [url] = splitUrlTrailing(m);
    if (isShareUrl(url) && !seen.has(url)) { seen.add(url); out.push(url); }
    return m;
  });
  return out;
}

/** 卡片渲染時已經抓過同一頁的話，把結果餵進來，省掉重複請求 */
function primeShareUrl(short, canonical) {
  if (!short || !canonical || short === canonical) return;
  if (!isShareUrl(short) || !POST_URL_RE.test(canonical)) return;
  shareUrlCache.set(short, canonical);
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&#0*64;/g, '@')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCharCode(+d); } catch (e) { return _; } })
    .replace(/&amp;/g, '&');
}

/** 從 HTML 抽出正式網址。屬性順序不固定，正反兩種寫法都試。 */
function canonicalFromHtml(html) {
  const pats = [
    /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i,
    /<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:url["']/i,
    /<meta[^>]+property=["']al:android:url["'][^>]*content=["']([^"']+)["']/i,
  ];
  for (const re of pats) {
    const m = re.exec(html);
    if (m && m[1]) return decodeHtmlEntities(m[1]).trim();
  }
  return '';
}

/** 還原單一分享連結。失敗（離線、被擋、解析不出）一律原樣回傳，不吵不報錯。 */
async function resolveShareUrl(raw) {
  if (!isShareUrl(raw)) return raw;
  if (shareUrlCache.has(raw)) return shareUrlCache.get(raw);

  try {
    const res = await requestUrl({
      url: raw,
      headers: { 'User-Agent': BOT_UA, 'Accept': 'text/html,application/xhtml+xml' },
      throw: false,
    });
    if (!res || res.status >= 400) return raw;

    let out = canonicalFromHtml(res.text || '');
    if (!out || !POST_URL_RE.test(out)) return raw;

    out = cleanUrl(out);   // 還原後的正式網址本身也可能帶參數
    shareUrlCache.set(raw, out);
    return out;
  } catch (e) {
    return raw;
  }
}

/* ============ 工具函式 ============ */

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function isThreadsUrl(url) {
  const h = hostOf(url);
  return h === 'threads.net' || h === 'threads.com';
}

function isInstagramUrl(url) {
  const h = hostOf(url);
  return h === 'instagram.com' || h === 'instagr.am';
}

function isYouTubeUrl(url) {
  const h = hostOf(url);
  return h === 'youtube.com' || h === 'youtu.be' || h === 'm.youtube.com'
    || h === 'music.youtube.com';
}

// Meta 系平台共用同一套 oEmbed + 降級抓取邏輯
function isMetaUrl(url) {
  return isThreadsUrl(url) || isInstagramUrl(url);
}

/** 去除手機 App 分享連結附帶的追蹤參數（?igsh=、?xmt= 等）。
 *  Meta 的 oEmbed 對帶陌生參數的網址經常直接拒絕，
 *  這是「手機貼上失效、電腦貼上正常」的主因 */
function canonicalMetaUrl(url) {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/** 去掉路徑結尾的斜線：https://a.com/x 與 https://a.com/x/ 是同一頁，
 *  不該分裂成兩筆快取（分裂會導致其中一種寫法命中舊的失敗結果）。
 *  根路徑 "/" 保留，query 與 hash 一律不動。 */
function stripTrailingSlash(url) {
  try {
    const u = new URL(url);
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.href;
  } catch {
    return url;
  }
}

function needsImageProxy(imageUrl) {
  return /cdninstagram|fbcdn|twimg|pbs\.twimg/i.test(imageUrl);
}

/** 快取 key 的唯一真理：
 *  Meta 系網址去掉 query／hash（oEmbed 對陌生參數很敏感），其餘保留 query（例如 YouTube 的 ?v=）；
 *  兩者都去掉結尾斜線，讓 /x 與 /x/ 共用同一筆快取。 */
function cacheKeyOf(url) {
  return stripTrailingSlash(isMetaUrl(url) ? canonicalMetaUrl(url) : url);
}

function faviconUrl(hostname) {
  return 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(hostname) + '&sz=64';
}

function isSoloParagraph(p) {
  const children = Array.from(p.childNodes);
  if (children.length !== 1) return false;
  const child = children[0];
  if (child.nodeType !== 1 || child.tagName !== 'A') return false;
  const href = child.getAttribute('href') ?? '';
  const text = child.textContent?.trim() ?? '';
  let decoded = href;
  try { decoded = decodeURIComponent(href); } catch {}
  return (text === href || text === decoded) &&
    (href.startsWith('http://') || href.startsWith('https://'));
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  try {
    const doc = new DOMParser().parseFromString(str, 'text/html');
    return doc.documentElement.textContent || str;
  } catch (e) {
    return str
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
  }
}

function extractTextFromHtml(htmlStr) {
  if (!htmlStr) return '';
  const stripped = htmlStr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return decodeHtmlEntities(stripped);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/* ============ Metadata 解析 ============ */

/** 依編碼正確解碼 requestUrl 的回應。
 *  res.text 一律當 UTF-8，會讓 Shift_JIS / EUC-JP（日文老站）、Big5（中文老站）變亂碼。
 *  改讀 arrayBuffer，從 HTTP charset 或 HTML 內 <meta charset> 偵測真正編碼再解。 */
function decodeHtml(res) {
  const buf = res.arrayBuffer;
  if (!buf) return res.text || '';

  // 1. 先從 HTTP header 的 content-type 找 charset
  let charset = '';
  const ct = (res.headers?.['content-type'] || res.headers?.['Content-Type'] || '').toLowerCase();
  let m = ct.match(/charset=([^;]+)/);
  if (m) charset = m[1].trim();

  // 2. header 沒有就用 UTF-8 先粗解前 2KB，從 <meta> 找 charset 宣告
  if (!charset) {
    try {
      const head = new TextDecoder('utf-8').decode(buf.slice(0, 2048)).toLowerCase();
      m = head.match(/<meta[^>]+charset=["']?([\w-]+)/)
        || head.match(/charset\s*=\s*["']?([\w-]+)/);
      if (m) charset = m[1].trim();
    } catch (e) {}
  }

  // 3. 正規化常見別名
  charset = (charset || 'utf-8').replace(/^x-/, '');
  if (charset === 'shift-jis' || charset === 'shift_jis' || charset === 'sjis') charset = 'shift_jis';
  if (charset === 'euc-jp') charset = 'euc-jp';
  if (charset === 'big5' || charset === 'big5-hkscs') charset = 'big5';
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gbk';

  // 4. 用偵測到的編碼解碼；不支援就退回 UTF-8
  try {
    return new TextDecoder(charset).decode(buf);
  } catch (e) {
    try { return new TextDecoder('utf-8').decode(buf); }
    catch (e2) { return res.text || ''; }
  }
}

function parseMetadata(html, url) {
  const hostname = hostOf(url);

  /* 這頁已經抓回來了，順手把 canonical 記給「還原分享連結」用：
     之後在卡片上右鍵還原就是零額外網路請求。 */
  if (isShareUrl(url)) {
    try { primeShareUrl(url, canonicalFromHtml(html)); } catch (e) {}
  }

  let doc = null;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch {}

  const pick = (...selectors) => {
    if (!doc) return '';
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      const v = el?.getAttribute('content');
      if (v && v.trim()) return v.trim();
    }
    return '';
  };

  let title = pick('meta[property="og:title"]', 'meta[name="twitter:title"]');
  if (!title && doc) {
    title = doc.querySelector('title')?.textContent?.trim() || '';
  }

  const description = pick(
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
    'meta[name="description"]'
  );

  let image = pick(
    'meta[property="og:image"]',
    'meta[property="og:image:url"]',
    'meta[name="twitter:image"]'
  );

  // 退路 1：<link rel="image_src">（舊式但仍有網站在用）
  if (!image && doc) {
    image = doc.querySelector('link[rel="image_src"]')?.getAttribute('href') || '';
  }

  // 退路 2：掃描內容圖片。許多網站用 lazy loading，<img src> 是佔位圖，
  // 真實網址藏在 data-src / data-lazy-src / srcset 等屬性裡
  if (!image && doc) {
    const imgs = Array.from(doc.querySelectorAll('img')).slice(0, 30);
    for (const im of imgs) {
      const candidates = [
        im.getAttribute('data-src'),
        im.getAttribute('data-lazy-src'),
        im.getAttribute('data-original'),
        (im.getAttribute('data-srcset') || im.getAttribute('srcset') || '').trim().split(/[\s,]+/)[0],
        im.getAttribute('src'),
      ];
      const cand = candidates.find((c) => c && !c.startsWith('data:'));
      if (!cand) continue;
      // 跳過佔位圖與追蹤像素
      if (/blank|spacer|placeholder|loading|pixel|1x1|\.svg(\?|$)/i.test(cand)) continue;
      image = cand;
      break;
    }
  }

  // 退路 3：apple-touch-icon（高解析網站 icon，Apple 沒圖時的行為）
  if (!image && doc) {
    image = doc.querySelector('link[rel~="apple-touch-icon"]')?.getAttribute('href') || '';
  }

  if (image) {
    try { image = new URL(image, url).href; } catch { image = ''; }
  }

  return { title: title || hostname, description, image, hostname };
}

/* ============ 抓取：一般網站（UA 重試） ============ */

/** requestUrl 在部分平台（特別是行動版）不會自動跟隨 3xx，
 *  回來的是空的重導向頁，解析結果自然一片空白。
 *  典型情境：站方把 https://a.com/x 301 導到 https://a.com/x/。
 *  這裡手動跟隨，最多 MAX_REDIRECTS 次。 */
function headerOf(res, name) {
  const h = (res && res.headers) || {};
  const hit = Object.keys(h).find((k) => k.toLowerCase() === name);
  return hit ? h[hit] : '';
}

async function requestFollow(params) {
  let url = params.url;
  let res = null;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    res = await requestUrl(Object.assign({}, params, { url, throw: false }));
    if (!res || res.status < 300 || res.status >= 400) return res;
    const loc = headerOf(res, 'location');
    if (!loc) return res;
    try { url = new URL(loc, url).href; } catch { return res; }
  }
  return res;
}

async function fetchGenericMeta(url) {
  const hostname = hostOf(url);
  let best = null;

  // 第三段 PREVIEW_BOT_UA 只有在前兩段都沒抓到「非 hostname 標題 + 圖」時才會跑到
  // （700 行的提早跳出），所以一般網站不會多送請求
  for (const ua of [DESKTOP_UA, BOT_UA, PREVIEW_BOT_UA]) {
    try {
      const res = await requestFollow({
        url,
        headers: {
          'User-Agent': ua,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-TW,zh;q=0.9,ja;q=0.8,en;q=0.7',
        },
      });
      // 跟隨後仍是 3xx（例如沒給 Location）就跳過，別把空的重導向頁當成內容解析
      if (!res || res.status >= 300) continue;
      const htmlText = decodeHtml(res);
      if (!htmlText) continue;

      const meta = parseMetadata(htmlText, url);
      if (!best) {
        best = meta;
      } else {
        best = {
          title: best.title !== hostname ? best.title : meta.title,
          description: best.description || meta.description,
          image: best.image || meta.image,
          hostname,
        };
      }
      if (best.title !== hostname && best.image) break;
    } catch (e) {
      console.log('[LCP] fetch failed:', e.message);
    }
  }

  return best || { title: hostname, description: '', image: '', hostname };
}

/* ============ 抓取：Threads 特化 ============ */

async function fetchMetaPlatform(url) {
  const ig = isInstagramUrl(url);
  // showDesc：貼文內文本身就是內容本體，不受全域 SHOW_DESCRIPTION 限制
  const base = {
    title: ig ? 'Instagram' : 'Threads',
    description: '', image: '', hostname: hostOf(url), showDesc: true,
  };

  try {
    // Threads 與 Instagram 的 oEmbed 都由 Meta 後端提供
    const oembedUrl = ig
      ? 'https://www.instagram.com/api/v1/oembed/?url=' + encodeURIComponent(url)
      : 'https://www.threads.net/oembed/?url=' + encodeURIComponent(url);
    const res = await requestUrl({ url: oembedUrl, headers: { 'Accept': 'application/json' }, throw: false });
    if (res && res.status === 200) {
      const data = JSON.parse(res.text);
      if (data.author_name) base.title = '@' + data.author_name;
      if (data.html) base.description = extractTextFromHtml(data.html);
      if (data.title) base.description = base.description || data.title;
      if (data.thumbnail_url) base.image = data.thumbnail_url;
    }
  } catch (e) {
    console.log('[LCP] oEmbed failed:', e.message);
  }

  if (base.image) return base;

  for (const ua of [BOT_UA, DESKTOP_UA]) {
    try {
      const res = await requestFollow({
        url,
        headers: { 'User-Agent': ua, 'Accept': 'text/html,application/xhtml+xml' },
      });
      if (!res || res.status >= 300) continue;
      const html = decodeHtml(res);
      if (!html) continue;

      const meta = parseMetadata(html, url);
      if (meta.image) base.image = meta.image;
      if (!base.description && meta.description) base.description = meta.description;
      if ((!base.title || base.title === 'Threads' || base.title === 'Instagram') && meta.title !== base.hostname) base.title = meta.title;

      if (base.image) return base;

      const ldMatch = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
      if (ldMatch) {
        try {
          const json = JSON.parse(ldMatch[1]);
          const img = json.image || json.thumbnailUrl;
          if (img) {
            base.image = typeof img === 'string' ? img : (img.url || '');
            if (base.image) return base;
          }
        } catch (e) {}
      }

      const cdnMatch = html.match(/https:\/\/[^"'\s\\]+(?:cdninstagram|fbcdn)[^"'\s\\]+\.jpg[^"'\s\\]*/);
      if (cdnMatch) {
        base.image = decodeHtmlEntities(cdnMatch[0]).replace(/\\u0026/g, '&');
        return base;
      }
    } catch (e) {
      console.log('[LCP] Threads HTML fetch failed:', e.message);
    }
  }

  return base;
}

/* ============ 抓取入口（持久化快取） ============ */

/** 快取超過上限時，依時間戳淘汰最舊的項目（粗略 LRU）。
 *  base64 圖佔記憶體大宗，這道閘門避免長期使用後膨脹 */
/* 一次性遷移：把舊版塞在 data.json 裡的 base64 圖，全部寫成獨立檔案。
   跑完 data.json 會從 ~27MB 掉到幾百 KB。中途失敗也沒關係，下次啟動會繼續。 */
async function migrateBase64Cache() {
  const entries = Object.entries(state.cache).filter(([, v]) => v?.meta?.imageData);
  if (!entries.length) return 0;
  let done = 0;
  for (const [url, v] of entries) {
    const fname = await writeImageFile(url, v.meta.imageData);
    if (fname) v.meta.img = fname;
    delete v.meta.imageData;     // 寫檔失敗也刪掉：下次瀏覽到會重抓，總比讓 27MB 卡在那裡好
    done++;
    if (done % 20 === 0) await new Promise((r) => setTimeout(r, 0));   // 讓出 event loop
  }
  return done;
}

/* 一次性遷移：把「同一頁但結尾斜線不同」的舊快取併成一筆。
   舊版 https://a.com/x 與 https://a.com/x/ 會各存一筆，
   於是同一個連結換個寫法貼，可能命中另一筆舊的失敗結果。 */
function migrateCacheKeys() {
  let merged = 0;
  for (const oldKey of Object.keys(state.cache)) {
    const newKey = cacheKeyOf(oldKey);
    if (newKey === oldKey) continue;
    const incoming = state.cache[oldKey];
    const existing = state.cache[newKey];
    if (!existing) {
      state.cache[newKey] = incoming;
    } else {
      // 兩筆都在：留較新的，另一筆的圖檔一併刪掉，免得變成孤兒
      const winner = (existing.ts || 0) >= (incoming.ts || 0) ? existing : incoming;
      const loser = winner === existing ? incoming : existing;
      const lostImg = loser && loser.meta && loser.meta.img;
      if (lostImg && lostImg !== (winner.meta && winner.meta.img)) removeImageFile(lostImg);
      state.cache[newKey] = winner;
    }
    delete state.cache[oldKey];
    merged++;
  }
  return merged;
}

function pruneCache() {
  const keys = Object.keys(state.cache);
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  keys
    .sort((a, b) => (state.cache[a].ts || 0) - (state.cache[b].ts || 0))
    .slice(0, keys.length - MAX_CACHE_ENTRIES)
    .forEach((k) => {
      const fname = state.cache[k]?.meta?.img;
      delete state.cache[k];
      if (fname) removeImageFile(fname);   // 連圖片檔一起刪，不然會變孤兒檔案
    });
}

/** 同步查詢快取是否命中且仍有效（不發任何請求）。
 *  命中回傳 meta，未命中或過期回傳 null。
 *  用於渲染時判斷可否跳過骨架、直接畫卡片。 */
function getCachedMeta(url) {
  const key = cacheKeyOf(url);
  const entry = state.cache[key];
  if (!entry || !entry.meta) return null;
  const ttl = entry.meta.poor ? FAIL_TTL : META_TTL;
  if (Date.now() - (entry.ts || 0) < ttl || hasLocalImage(entry.meta)) {
    return entry.meta;
  }
  return null;
}

async function fetchMeta(url) {
  // Meta 系網址先正規化，讓「手機帶 igsh」與「電腦乾淨網址」共用同一筆快取
  url = cacheKeyOf(url);
  const entry = state.cache[url];
  if (entry && entry.meta) {
    const ttl = entry.meta.poor ? FAIL_TTL : META_TTL;
    if (Date.now() - (entry.ts || 0) < ttl || hasLocalImage(entry.meta)) {
      return entry.meta;
    }
  }

  let meta;
  try {
    meta = isMetaUrl(url) ? await fetchMetaPlatform(url) : await fetchGenericMeta(url);
  } catch (e) {
    const hostname = hostOf(url);
    meta = { title: hostname, description: '', image: '', hostname };
  }

  if (hasLocalImage(entry?.meta) && !hasLocalImage(meta)) {
    if (entry.meta.img) meta.img = entry.meta.img;
    else meta.imageData = entry.meta.imageData;
    meta.layout = entry.meta.layout;
  }

  // 品質判定：沒抓到圖也沒抓到實質標題／描述 → 視為失敗，走短 TTL
  const hostname = meta.hostname;
  meta.poor = !meta.image && !hasLocalImage(meta) && !meta.description &&
    (meta.title === hostname || meta.title === 'Threads' || meta.title === 'Instagram');

  state.cache[url] = { meta, ts: Date.now() };
  pruneCache();
  state.save();
  return meta;
}

/* ============ 圖片處理 ============ */

async function downscaleDataUri(dataUri, maxWidth, quality) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / img.naturalWidth);
        if (scale >= 1) { resolve(dataUri); return; }
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (e) { resolve(dataUri); }
    };
    img.onerror = () => resolve(dataUri);
    img.src = dataUri;
  });
}

async function fetchImageAsDataUri(imageUrl, pageUrl) {
  try {
    let referer = '';
    try { referer = new URL(pageUrl).origin + '/'; } catch {}

    const res = await requestUrl({
      url: imageUrl,
      headers: {
        'User-Agent': DESKTOP_UA,
        ...(referer ? { 'Referer': referer } : {}),
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      throw: false,
    });
    if (!res || res.status !== 200 || !res.arrayBuffer) return '';

    const ct = (res.headers?.['content-type'] || res.headers?.['Content-Type'] || 'image/jpeg').split(';')[0];
    if (!ct.startsWith('image/')) return '';

    let dataUri = 'data:' + ct + ';base64,' + arrayBufferToBase64(res.arrayBuffer);
    if (res.arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
      dataUri = await downscaleDataUri(dataUri, DOWNSCALE_WIDTH, 0.8);
    }
    return dataUri;
  } catch (e) {
    console.log('[LCP] image fetch failed:', e.message);
    return '';
  }
}

/** 把下載到的圖存成檔案，並把檔名寫進快取（不再把 base64 塞進 data.json）
 *  注意：key 要用「正規化後的網址」——fetchMeta 是用 canonicalMetaUrl 當 key 的，
 *  傳原始網址進來會查不到 entry（舊版就有這個潛在 bug）。 */
async function persistImage(pageUrl, dataUri) {
  // 快取 key 的規則必須跟 fetchMeta 完全一致：只有 Meta 系網址才正規化。
  // （對一般網址亂套 canonicalMetaUrl 會砍掉 ?v= 之類的 query → 查不到 entry）
  const key = cacheKeyOf(pageUrl);
  const entry = state.cache[key] || state.cache[pageUrl];
  const fname = await writeImageFile(key, dataUri);
  if (!fname) return '';
  if (entry?.meta) {
    entry.meta.img = fname;
    delete entry.meta.imageData;   // 舊版殘留的 base64 一併清掉
    state.save();
  }
  return fname;
}

/** 載入圖片並回傳實際尺寸；失敗回 null（兼作直連可用性探測） */
function loadImageDims(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Apple 式主色提取：縮到 24×24 取樣，量化分箱統計，
 *  忽略近白／近黑，並用飽和度加權讓主題色贏過大片灰底。
 *  回傳 [r, g, b] 或 null（圖片載入失敗、CORS 污染等）。 */
function extractDominantColor(src) {
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const S = 24;
        const canvas = document.createElement('canvas');
        canvas.width = S;
        canvas.height = S;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, S, S);
        const data = ctx.getImageData(0, 0, S, S).data; // 跨域未授權時這行會丟錯

        const bins = new Map();
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
          if (a < 125) continue;
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const light = (max + min) / 2;
          if (light > 242 || light < 14) continue; // 近白近黑不具代表性
          const key = ((r >> 5) << 10) | ((g >> 5) << 5) | (b >> 5);
          const bin = bins.get(key) || { r: 0, g: 0, b: 0, n: 0, sat: 0 };
          bin.r += r; bin.g += g; bin.b += b; bin.n++;
          bin.sat += (max - min);
          bins.set(key, bin);
        }
        if (!bins.size) { resolve(null); return; }

        let best = null, bestScore = -1;
        bins.forEach((bin) => {
          const score = bin.n * (1 + (bin.sat / bin.n) / 128);
          if (score > bestScore) { bestScore = score; best = bin; }
        });
        resolve([
          Math.round(best.r / best.n),
          Math.round(best.g / best.n),
          Math.round(best.b / best.n),
        ]);
      } catch (e) {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** 依相對亮度判斷主色是深是淺，決定文字用白或黑 */
function isDarkTint(tint) {
  const [r, g, b] = tint;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 150;
}

/** 取得可顯示的圖片來源：本地快取 → 防盜連 CDN 直接下載 → 直連探測 → 失敗下載補救
 *  尺寸量測結果存進快取（meta.dims），Canvas 重掛載卡片時不必重新解碼圖片 */
async function resolveImage(pageUrl, meta) {
  // 已有本地圖（新版＝檔案；舊版＝base64，順手遷移成檔案）
  if (hasLocalImage(meta)) {
    if (meta.imageData && !meta.img) {
      const fname = await persistImage(pageUrl, meta.imageData);
      if (fname) { meta.img = fname; delete meta.imageData; }
    }
    const src = localImageSrc(meta);
    if (!meta.dims) {
      meta.dims = await loadImageDims(src);
      state.save();
    }
    return { src, dims: meta.dims };
  }
  if (!meta.image) return { src: '', dims: null };

  // 下載回來 → 存成檔案 → 用檔案的 app:// 網址顯示
  const download = async () => {
    const d = await fetchImageAsDataUri(meta.image, pageUrl);
    if (!d) return null;
    const fname = await persistImage(pageUrl, d);
    if (fname) meta.img = fname;
    const src = fname ? imgResource(fname) : d;   // 寫檔失敗 → 這次仍用 data URI 顯示（不寫進快取）
    meta.dims = await loadImageDims(src);
    state.save();
    return { src, dims: meta.dims };
  };

  if (needsImageProxy(meta.image) || isMetaUrl(pageUrl)) {
    return (await download()) || { src: '', dims: null };
  }

  if (meta.dims) return { src: meta.image, dims: meta.dims };

  const dims = await loadImageDims(meta.image);
  if (dims) {
    meta.dims = dims;
    state.save();
    return { src: meta.image, dims };
  }

  return (await download()) || { src: '', dims: null };
}

/** 開啟按鈕：Live Preview 與行動端 Canvas 共用。
 *  桌面 hover 浮現；行動端常駐顯示並加大觸控目標（CSS 以 .is-mobile 切換） */
function buildOpenButton(url) {
  const btn = document.createElement('div');
  btn.className = 'lcp-open-btn';
  btn.setAttribute('aria-label', t('Open link'));
  btn.innerHTML = EXTLINK_SVG;
  const open = (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.open(url, '_blank');
  };
  btn.addEventListener('mousedown', open);
  btn.addEventListener('touchend', open);
  return btn;
}

/* ============ 卡片渲染（Apple 三版型） ============ */

function createSkeleton(url) {
  const wrap = document.createElement('div');
  wrap.className = 'lcp-card lcp-card--compact lcp-skeleton';

  const body = document.createElement('div');
  body.className = 'lcp-body';

  const l1 = document.createElement('div');
  l1.className = 'lcp-skeleton-line lcp-skeleton-line--title';

  const host = document.createElement('div');
  host.className = 'lcp-domain';
  host.textContent = hostOf(url);

  body.append(l1, host);

  const thumb = document.createElement('div');
  thumb.className = 'lcp-thumb lcp-thumb--skeleton';

  wrap.append(body, thumb);
  return wrap;
}

/** 網域列：favicon ＋ 裸網域（favicon 載不到時退回地球 icon） */
function buildDomainRow(hostname) {
  const row = document.createElement('div');
  row.className = 'lcp-domain';

  const fav = document.createElement('img');
  fav.className = 'lcp-favicon';
  fav.src = faviconUrl(hostname);
  fav.onerror = () => {
    const span = document.createElement('span');
    span.className = 'lcp-favicon lcp-favicon--fallback';
    span.innerHTML = GLOBE_SVG;
    fav.replaceWith(span);
  };
  row.appendChild(fav);

  row.appendChild(document.createTextNode(hostname));
  return row;
}

function buildTitle(meta) {
  const el = document.createElement('div');
  el.className = 'lcp-title';
  el.textContent = meta.title || meta.hostname;
  return el;
}

function buildDesc(meta) {
  if ((!SHOW_DESCRIPTION && !meta.showDesc) || !meta.description) return null;
  const el = document.createElement('div');
  el.className = 'lcp-desc';
  el.textContent = meta.description;
  return el;
}

/* 在卡片上掛「淨化 / 還原」右鍵選單。
   這條網址沒事可做就不掛 —— 右鍵維持 Obsidian 原本的行為，不多事。 */
function attachCleanMenu(wrap, url, opts) {
  const s = cleanSettings();
  if (s.cleanLinks === false) return;

  const cleaned = cleanUrl(url);
  const isShare = isShareUrl(url) && s.expandShareLinks !== false;
  if (cleaned === url && !isShare) return;

  wrap.addEventListener('contextmenu', (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    const menu = new Menu();

    if (isShare) {
      // 分享連結：追蹤碼在路徑裡，要換成原始網址才算真的乾淨。
      // 卡片渲染時已抓過這頁，canonical 通常已在快取中 → 即時完成。
      menu.addItem((i) => i.setTitle(t('Restore original URL')).setIcon('unfold-horizontal')
        .onClick(async () => {
          const full = await resolveShareUrl(url);
          if (full === url) { new Notice(t('Could not resolve this share link')); return; }
          applyCleanToSource(url, full, opts);
        }));
    }

    if (cleaned !== url) {
      menu.addItem((i) => i.setTitle(t('Clean this link')).setIcon('eraser')
        .onClick(() => applyCleanToSource(url, cleaned, opts)));
    }

    menu.addItem((i) => i.setTitle(t('Copy cleaned link')).setIcon('copy')
      .onClick(async () => {
        try {
          const best = isShare ? await resolveShareUrl(url) : cleaned;
          await navigator.clipboard.writeText(best);
          new Notice(t('Copied cleaned link'));
        } catch (e) { new Notice(t('Clean failed: {{msg}}', { msg: e.message })); }
      }));

    menu.showAtMouseEvent(evt);
  });
}

/** 把處理後的網址寫回來源。
 *  Live Preview 走 CodeMirror（卡片即時重繪、只算一步 undo）；
 *  閱讀模式沒有 editor，只能改寫檔案本身。 */
async function applyCleanToSource(url, cleaned, opts) {
  const plugin = state.plugin;
  if (!plugin) return;

  // ① Live Preview：直接改 CM 文件
  if (opts.lpView && opts.lpContainer) {
    try {
      const view = opts.lpView;
      const pos = view.posAtDOM(opts.lpContainer);
      const line = view.state.doc.lineAt(pos);
      const next = line.text.split(url).join(cleaned);
      if (next !== line.text) {
        view.dispatch({ changes: { from: line.from, to: line.to, insert: next } });
        new Notice(tn(1, 'Cleaned {{n}} link', 'Cleaned {{n}} links'));
        return;
      }
    } catch (e) { /* 落到檔案改寫 */ }
  }

  // ② 閱讀模式 / 其他：改寫來源檔案
  const app = plugin.app;
  const path = opts.sourcePath || app.workspace.getActiveFile()?.path;
  const file = path ? app.vault.getAbstractFileByPath(path) : null;
  if (!file) { new Notice(t('Could not locate the source note')); return; }

  try {
    const rewrite = (data) => data.split(url).join(cleaned);
    if (app.vault.process) await app.vault.process(file, rewrite);
    else await app.vault.modify(file, rewrite(await app.vault.read(file)));
    new Notice(tn(1, 'Cleaned {{n}} link', 'Cleaned {{n}} links'));
  } catch (e) {
    new Notice(t('Clean failed: {{msg}}', { msg: e.message }));
  }
}

async function renderCard(wrap, url, meta, opts = {}) {
  /* 快速路徑（同步、不閃骨架）只在「能安全直接顯示」時啟用：
     A. 已有本地 base64 圖 + 尺寸 → 直接用，最安全
     B. 確定無圖的純文字卡 → 無需載圖
     C. 直連圖但「不需防盜連代理」+ 已有尺寸 → 網址可直接顯示
     其餘情況（需代理但還沒下載成 base64、缺尺寸等）一律走 resolveImage，
     避免把被 CDN 擋的網址當 src 而破圖／空卡。 */
  let src, dims, tint;
  const hasLocalImg = hasLocalImage(meta) && !!meta.dims;
  const noImg = !meta.image && !hasLocalImage(meta);
  const safeDirectImg = !!meta.image && !!meta.dims &&
    !needsImageProxy(meta.image) && !isMetaUrl(url);

  if (hasLocalImg) {
    src = localImageSrc(meta); dims = meta.dims; tint = meta.tint || null;
  } else if (noImg) {
    src = ''; dims = null; tint = null;
  } else if (safeDirectImg) {
    src = meta.image; dims = meta.dims; tint = meta.tint || null;
  } else {
    // 慢但可靠：處理防盜連代理、補尺寸、補主色
    ({ src, dims } = await resolveImage(url, meta));
    tint = null;
    if (src) {
      tint = meta.tint;
      if (tint === undefined) {
        tint = await extractDominantColor(src);
        meta.tint = tint || null;
        state.save();
      }
    }
  }

  /* icon 類圖片：尺寸偏小（apple-touch-icon、favicon、小縮圖） */
  const iconLike = !!(dims && Math.max(dims.w, dims.h) <= 256);
  /* 直向圖：大卡 hero 改裁 1:1 方形，避免 1.91:1 砍掉太多、也避免卡片過長 */
  const portrait = !!(dims && dims.h > dims.w * 1.1);

  /* 版型決策（Apple 邏輯）：
     大圖（寬 >= 320）→ 大卡（直向圖裁方形）
     小圖 → 緊湊卡（縮圖在右）
     無圖 → 純文字卡
     Canvas ＋ icon 類圖 → icon 卡（主色鋪滿、icon 置中） */
  /* Threads 貼文：og:image 只有頭像/佔位圖/貼文照片（詳見 imgKind），沒有「貼文截圖」
     可抓 → 學 iMessage：用 title + description（貼文全文，含換行）自己排出文字卡。 */
  const isThreadPost = /(^|\.)threads\.(net|com)$/.test(meta.hostname || '') && !!(meta.description || '').trim();
  let layout;
  if (isThreadPost) {
    layout = 'thread';        // Canvas 內也用 Threads 版型（否則 hero 會是大頭貼）
  } else if (opts.canvas) {
    layout = src ? (iconLike ? 'canvas-icon' : 'canvas') : 'canvas-text';
  } else if (!src) {
    layout = 'text';
  } else if (dims && dims.w >= LARGE_MIN_WIDTH && !iconLike) {
    layout = 'large';
  } else {
    layout = 'compact';
  }

  wrap.textContent = '';
  wrap.setAttribute('role', 'link');
  wrap.setAttribute('tabindex', '0');

  const body = document.createElement('div');
  body.className = 'lcp-body';

  if (layout === 'thread') {
    /* Threads 貼文卡（仿官方 embed / iMessage 預覽）：
       作者列（頭像＋帳號＋Threads 標誌）→ 貼文全文 → 貼文照片（有的話）→ 底部灰帶 */
    wrap.className = 'lcp-card lcp-card--thread';
    /* og:image 三種可能：-19/＝作者頭像→作者列；-15/＝貼文照片→內文下方；rsrc.php＝佔位圖→不顯示 */
    const rawImg = meta.image || '';
    const imgKind = /rsrc\.php|static\.cdninstagram/.test(rawImg) ? 'none'
      : /\/t\d+[\d.-]*-19\//.test(rawImg) ? 'avatar'
      : (src ? 'photo' : 'none');
    const head = document.createElement('div');
    head.className = 'lcp-thread-head';
    if (src && imgKind === 'avatar') {
      const av = document.createElement('img');
      av.className = 'lcp-thread-avatar';
      av.src = src;
      av.onerror = () => av.remove();
      head.appendChild(av);
    }
    const nm = document.createElement('div');
    nm.className = 'lcp-thread-name';
    const hm = /[（(]\s*@([\w.]+)\s*[）)]/.exec(meta.title || '');
    nm.textContent = hm ? hm[1] : (meta.title || meta.hostname);
    head.appendChild(nm);
    const lg = document.createElement('span');
    lg.className = 'lcp-thread-logo';
    lg.innerHTML = THREADS_SVG;
    head.appendChild(lg);
    const txt = document.createElement('div');
    txt.className = 'lcp-thread-text';
    txt.textContent = meta.description;
    body.appendChild(buildTitle(meta));
    body.appendChild(buildDomainRow(meta.hostname));
    if (src && imgKind === 'photo') {
      // lcp-has-photo 取代原本的 :has(.lcp-thread-photo)：
      // 這個條件 JS 這裡就已經知道了，不必再叫瀏覽器回頭查一次子樹。
      // （同一份卡片程式碼的 .lcp-has-card 早就是這個做法）
      wrap.classList.add('lcp-has-photo');
      const ph = document.createElement('div');
      ph.className = 'lcp-thread-photo';
      ph.style.backgroundImage = 'url("' + src + '")';
      if (dims && dims.w && dims.h) ph.style.aspectRatio = dims.w + ' / ' + dims.h;
      wrap.append(head, txt, ph, body);
    } else {
      wrap.append(head, txt, body);
    }

  } else if (layout === 'large') {
    wrap.className = 'lcp-card lcp-card--large';
    const hero = document.createElement('div');
    hero.className = 'lcp-hero' + (portrait ? ' lcp-hero--portrait' : '');
    hero.style.backgroundImage = 'url("' + src + '")';
    body.appendChild(buildTitle(meta));
    const d = buildDesc(meta);
    if (d) body.appendChild(d);
    body.appendChild(buildDomainRow(meta.hostname));
    wrap.append(hero, body);

  } else if (layout === 'compact') {
    wrap.className = 'lcp-card lcp-card--compact';
    body.appendChild(buildTitle(meta));
    const d = buildDesc(meta);
    if (d) body.appendChild(d);
    body.appendChild(buildDomainRow(meta.hostname));
    const thumb = document.createElement('div');
    thumb.className = 'lcp-thumb' + (iconLike ? ' lcp-thumb--icon' : '');
    thumb.style.backgroundImage = 'url("' + src + '")';
    wrap.append(body, thumb);

  } else if (layout === 'canvas-icon') {
    wrap.className = 'lcp-card lcp-card--canvas lcp-card--canvas-icon';
    const stage = document.createElement('div');
    stage.className = 'lcp-icon-stage';
    const iconImg = document.createElement('img');
    iconImg.className = 'lcp-icon-img';
    iconImg.src = src;
    stage.appendChild(iconImg);
    body.appendChild(buildTitle(meta));
    body.appendChild(buildDomainRow(meta.hostname));
    wrap.append(stage, body);
    if (tint) {
      wrap.classList.add('lcp-card--solid');
      wrap.classList.add(isDarkTint(tint) ? 'lcp-on-dark' : 'lcp-on-light');
    }

  } else if (layout === 'text') {
    wrap.className = 'lcp-card lcp-card--text';
    body.appendChild(buildTitle(meta));
    body.appendChild(buildDomainRow(meta.hostname));
    wrap.append(body);

  } else if (layout === 'canvas') {
    wrap.className = 'lcp-card lcp-card--canvas';
    const hero = document.createElement('div');
    hero.className = 'lcp-hero';
    hero.style.backgroundImage = 'url("' + src + '")';
    body.appendChild(buildTitle(meta));
    const d = buildDesc(meta);
    if (d) body.appendChild(d);
    body.appendChild(buildDomainRow(meta.hostname));
    wrap.append(hero, body);

  } else { // canvas-text
    wrap.className = 'lcp-card lcp-card--canvas lcp-card--canvas-text';
    body.appendChild(buildTitle(meta));
    const d = buildDesc(meta) || (meta.description ? (() => {
      const el = document.createElement('div');
      el.className = 'lcp-desc';
      el.textContent = meta.description;
      return el;
    })() : null);
    if (d) body.appendChild(d); // 無圖的 canvas 卡片空間大，描述放回來填充
    body.appendChild(buildDomainRow(meta.hostname));
    wrap.append(body);
  }

  /* 染色套用：icon 卡（solid）鋪滿主色，其餘卡片 12% 淡染 */
  if (tint) {
    wrap.style.setProperty('--lcp-tint', tint.join(', '));
    if (!wrap.classList.contains('lcp-card--solid')) {
      wrap.classList.add('lcp-card--tinted');
    }
  }

  // 右鍵：淨化 / 還原連結（Canvas 例外——節點網址存在 .canvas 的 JSON 裡，改寫方式不同）
  if (!opts.canvas) attachCleanMenu(wrap, url, opts);

  const handler = () => window.open(url, '_blank');
  if (opts.canvas) {
    wrap.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handler();
    });
    // 行動端：觸控雙點不可靠，補一顆常駐開啟按鈕
    if (Platform.isMobile) {
      wrap.appendChild(buildOpenButton(url));
    }
  } else if (!opts.editor) {
    // Live Preview（editor）的互動由 widget 容器統一管理：單擊選取、⌘+單擊開啟
    wrap.addEventListener('click', handler);
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') handler(); });
  }
}

/* ============ Live Preview（編輯模式）擴充 ============ */

/* 拖曳選取期間的穩定機制：
   選取進行中只移除被蓋到的卡片、不把離開選取的行變回卡片，
   避免卡片高度差造成版面跳動、選取亂飄；放開後才重新結算。

   ⚠️ 2026-08-11 iOS 修正 —— 原本是「按下就算拖曳、放開一律重新結算」，
   於是每一次單純點擊、甚至每一次捲動，都會在 touchend 當下 dispatch 一輪 CM 更新。
   桌機沒事是因為 CM6 在 mousedown 就把游標定好了，重算發生在 mouseup、順序在後面；
   但 iOS 的合成 mousedown / click 是 touchend **之後**才送出的，等於把一次 view update
   插進「手指放開 → 點擊送達」的空窗 → 那一下被吃掉，使用者得點兩三次才有反應
   （WikiLink、Base 卡片同理，它們也靠合成 click 觸發）。
   改成三道閘門，任何一道不成立就不 dispatch：
     1. 位移超過門檻才算拖曳 —— 單純點一下根本不進入拖曳狀態
     2. 真的因為拖曳而移除過卡片才需要補回 —— 純捲動不會動到選取，也就不必重算
     3. dispatch 一律延到下一個 task —— 永不落在 touchend → click 的空窗中間 */
const DRAG_THRESHOLD = 4;   // px；手指按住本來就會微晃，低於此距離視為單純點擊
let lcpPointerDown = false;
let lcpDragging = false;
let lcpStripped = false;    // 本次手勢真的移除過卡片 → 放開後才需要重新結算
let lcpStartX = 0;
let lcpStartY = 0;
let RefreshAnno = null;

function buildLivePreviewExtension() {
  if (!cm) return null;
  const { EditorView, Decoration, WidgetType } = cm.view;
  const { StateField } = cm.state;

  const URL_LINE = /^(https?:\/\/\S+)$/;

  class CardWidget extends WidgetType {
    constructor(url) {
      super();
      this.url = url;
    }
    eq(other) {
      return other.url === this.url;
    }
    toDOM(view) {
      const container = document.createElement('div');
      container.className = 'lcp-lp-container';

      const inner = document.createElement('div');
      inner.className = 'lcp-lp-inner';
      container.appendChild(inner);

      const skeleton = createSkeleton(this.url);
      inner.appendChild(skeleton);
      fetchMeta(this.url).then((meta) =>
        // lpView / lpContainer：右鍵還原連結時用來定位這張卡在文件的哪一行
        renderCard(skeleton, this.url, meta, { editor: true, lpView: view, lpContainer: container })
      );

      // 編輯按鈕（鉛筆）：還原並反白裸網址供編輯
      // 桌面 hover 浮現；行動端常駐（觸控沒有 hover 也沒有 ⌘）
      const selectLine = () => {
        try {
          const pos = view.posAtDOM(container);
          const line = view.state.doc.lineAt(pos);
          view.dispatch({ selection: { anchor: line.from, head: line.to } });
          view.focus();
        } catch (err) {}
      };
      const editBtn = document.createElement('div');
      editBtn.className = 'lcp-open-btn';
      editBtn.setAttribute('aria-label', t('Edit URL'));
      editBtn.innerHTML = PENCIL_SVG;
      const onEdit = (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectLine();
      };
      editBtn.addEventListener('mousedown', onEdit);
      editBtn.addEventListener('touchend', onEdit);
      inner.appendChild(editBtn);

      // 單擊＝開啟連結（卡片的主動作）
      // ⌘/Ctrl＋單擊＝選取編輯（次要動作的鍵盤捷徑）
      // ⚠️ 掛在 inner 不是 container：container 是區塊 widget、佔滿整行寬，
      //    但卡片只有 420px → 掛 container 會讓卡片右側的空白也能點（2026-08-11 修）。
      //    inner 的 max-width 就是卡片寬度，點擊範圍因此等於看得見的卡片。
      inner.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('.lcp-open-btn')) return;
        e.preventDefault();
        if (e.metaKey || e.ctrlKey) {
          selectLine();
          return;
        }
        window.open(this.url, '_blank');
      });

      return container;
    }
    ignoreEvent() {
      return true; // 事件交給容器自己的 handler
    }
  }

  function buildDecos(state) {
    // 純 Source Mode 不渲染，維持原始文字
    if (editorLivePreviewField) {
      const lp = state.field(editorLivePreviewField, false);
      if (lp === false) return Decoration.none;
    }

    const widgets = [];
    const doc = state.doc;
    for (let i = 1; i <= doc.lines; i++) {
      const line = doc.line(i);
      const m = line.text.trim().match(URL_LINE);
      if (!m) continue;

      // 游標或選取範圍碰到這一行 → 還原裸網址供編輯
      let onLine = false;
      for (const r of state.selection.ranges) {
        if (r.from <= line.to && r.to >= line.from) { onLine = true; break; }
      }
      if (onLine) continue;

      widgets.push(
        Decoration.replace({
          widget: new CardWidget(m[1]),
          block: true,
        }).range(line.from, line.to)
      );
    }
    return Decoration.set(widgets);
  }

  /* 移除與目前選取重疊的卡片（不新增任何卡片） */
  function stripSelected(decos, state) {
    return decos.update({
      filter: (from, to) => {
        for (const r of state.selection.ranges) {
          if (r.from <= to && r.to >= from) return false;
        }
        return true;
      },
    });
  }

  RefreshAnno = cm.state.Annotation.define();

  // 區塊型 widget 必須由 StateField 提供（CM6 限制，ViewPlugin 不行）
  const field = StateField.define({
    create: buildDecos,
    update(value, tr) {
      if (tr.annotation(RefreshAnno) || tr.docChanged) {
        return buildDecos(tr.state);
      }
      if (tr.selection) {
        /* 指標還按著、而且已經拉出非空選取 → 視同拖曳中。
           補的是「滑鼠按下後迅速拖出編輯器」的漏網：那之後 CM 自己接管選取更新，
           editor 收不到 mousemove，門檻永遠達不到，版面就會在拖曳中跳動 */
        if (lcpPointerDown && !lcpDragging && !tr.state.selection.main.empty) lcpDragging = true;
        // 拖曳中：只還原被選到的，不變回卡片 → 版面穩定
        if (lcpDragging) {
          lcpStripped = true;   // 有移除過 → 放開時才需要重新結算
          return stripSelected(value.map(tr.changes), tr.state);
        }
        return buildDecos(tr.state);
      }
      return value.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  /* 在編輯器內按下滑鼠／觸控只記起點，**位移超過門檻**才進入「拖曳中」
     （放開由 plugin 的全域監聽處理）。單純點一下永遠不會進入拖曳狀態，
     放開時也就不會 dispatch —— 這是 iOS 點擊被吃掉的主因 */
  const beginPointer = (x, y) => {
    lcpPointerDown = true;
    lcpDragging = false;
    lcpStripped = false;
    lcpStartX = x;
    lcpStartY = y;
  };
  const movePointer = (x, y) => {
    if (!lcpPointerDown || lcpDragging) return;   // 已經是拖曳就不用再比，滑鼠移動時這裡會很頻繁
    if (Math.abs(x - lcpStartX) > DRAG_THRESHOLD || Math.abs(y - lcpStartY) > DRAG_THRESHOLD) {
      lcpDragging = true;
    }
  };

  const dragWatch = EditorView.domEventHandlers({
    mousedown: (e) => { beginPointer(e.clientX, e.clientY); return false; },
    mousemove: (e) => { movePointer(e.clientX, e.clientY); return false; },
    touchstart: (e) => {
      const p = e.touches?.[0];
      if (p) beginPointer(p.clientX, p.clientY);
      return false;
    },
    touchmove: (e) => {
      const p = e.touches?.[0];
      if (p) movePointer(p.clientX, p.clientY);
      return false;
    },
  });

  return [field, dragWatch];
}

/* ============ Plugin 主體 ============ */

class LinkCardPlugin extends Plugin {
  async onload() {
    const data = await this.loadData();
    state.cache = data?.cache || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data?.settings);

    // 圖片倉庫：<vault>/.obsidian/plugins/link-card-preview/images/
    state.adapter = this.app.vault.adapter;
    state.imgDir = this.manifest.dir + '/' + IMG_SUBDIR;

    // 淨化連結要用到外掛本身（讀設定、寫檔案）
    state.plugin = this;

    let saveTimer = null;
    state.save = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        this.saveData({ cache: state.cache, settings: this.settings }).catch(() => {});
      }, 1500);
    };

    // 一次性遷移：舊版 data.json 裡的 base64 圖 → 獨立檔案（背景跑，不擋啟動）
    setTimeout(async () => {
      try {
        const merged = migrateCacheKeys();
        const n = await migrateBase64Cache();
        if (n || merged) {
          await this.saveData({ cache: state.cache, settings: this.settings });
        }
        if (n) {
          new Notice(t('Link Card Preview: moved {{n}} images from data.json to images/', { n }), 6000);
        }
      } catch (e) { console.log('[LCP] migrate failed:', e.message); }
    }, 1500);

    this.addSettingTab(new LinkCardSettingTab(this.app, this));

    this.setupCleanLinks();

    this.addCommand({
      id: 'lcp-clear-cache',
      name: t('Clear link card cache'),
      callback: async () => {
        // 連圖片檔一起清掉，不然 images/ 會留一堆孤兒
        const files = Object.values(state.cache).map((v) => v?.meta?.img).filter(Boolean);
        state.cache = {};
        await this.saveData({ cache: {}, settings: this.settings });
        for (const f of files) await removeImageFile(f);
        new Notice(t('Link Card Preview: cache cleared'));
      },
    });

    // 預覽模式：渲染卡片
    this.registerMarkdownPostProcessor((el, ctx) => {
      const paragraphs = el.querySelectorAll('p');
      paragraphs.forEach((p) => {
        if (!isSoloParagraph(p)) return;
        const url = p.querySelector('a').getAttribute('href');
        const skeleton = createSkeleton(url);
        p.replaceWith(skeleton);
        // sourcePath：右鍵淨化 / 還原時要靠它知道該改哪個檔案
        fetchMeta(url).then((meta) => renderCard(skeleton, url, meta, { sourcePath: ctx?.sourcePath }));
      });
    });

    // 編輯模式（Live Preview）：渲染卡片，單擊開啟、鉛筆按鈕選取編輯
    const lpExtension = buildLivePreviewExtension();
    if (lpExtension) {
      this.registerEditorExtension(lpExtension);

      // 放開滑鼠／手指才結束「拖曳中」狀態並重新結算卡片
      // （掛在 document 上：拖到編輯器外放開也要能收尾）
      const endDrag = () => {
        if (!lcpPointerDown) return;
        // 兩道閘門都成立才重算：真的拖曳過（位移夠大）、而且真的因此移除過卡片。
        // 單純點擊與純捲動都會走到這裡，但兩者都不該 dispatch（見 1424 行的 iOS 說明）
        const needsRefresh = lcpDragging && lcpStripped;
        lcpPointerDown = false;
        lcpDragging = false;
        lcpStripped = false;
        if (!needsRefresh || !RefreshAnno) return;
        // 延到下一個 task：保證這輪 CM 更新永遠不會插進 touchend → 合成 click 的空窗
        window.setTimeout(() => {
          this.app.workspace.iterateAllLeaves((leaf) => {
            const v = leaf.view;
            if (v instanceof MarkdownView && v.editor?.cm) {
              try {
                v.editor.cm.dispatch({ annotations: RefreshAnno.of(true) });
              } catch (e) {}
            }
          });
        }, 0);
      };
      this.registerDomEvent(document, 'mouseup', endDrag);
      this.registerDomEvent(document, 'touchend', endDrag);
      // iOS 手勢被系統接管時（捲動接手、通知橫幅、邊緣滑動）只發 touchcancel、不發 touchend。
      // 少了這行，lcpDragging 會卡在 true，之後每次選取變動都只移除卡片、不重建
      this.registerDomEvent(document, 'touchcancel', endDrag);
    }

    // Canvas：把 link node 的內嵌網頁換成 lcp 卡片
    this.setupCanvasPatch();

    // 編輯模式：貼上 Threads 連結時自動插入描述
    this.registerDomEvent(document, 'paste', async (evt) => {
      if (!this.settings.threadsPasteInsert) return;
      const text = evt.clipboardData?.getData('text/plain')?.trim();
      if (!text || !isMetaUrl(text)) return;

      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!activeView) return;

      const editor = activeView.editor;
      setTimeout(async () => {
        try {
          const meta = await fetchMeta(text);
          if (!meta.description) return;
          const cursor = editor.getCursor();
          const insertPos = { line: cursor.line, ch: editor.getLine(cursor.line).length };
          editor.replaceRange('\n' + meta.description, insertPos);
        } catch (e) {
          console.log('[LCP] paste insert failed:', e.message);
        }
      }, 100);
    });
  }

  /* ---- 淨化連結：編輯器右鍵、貼上攔截、指令 ---- */
  setupCleanLinks() {
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor) => {
      if (this.settings.cleanLinks === false) return;
      this.buildCleanMenu(menu, editor);
    }));

    this.registerEvent(this.app.workspace.on('editor-paste', (evt, editor) => this.onCleanPaste(evt, editor)));

    this.addCommand({
      id: 'lcp-clean-links',
      name: t('Clean tracking links in this note'),
      editorCallback: (editor) => this.cleanWholeNote(editor),
    });

    this.addCommand({
      id: 'lcp-restore-share-links',
      name: t('Restore share links in this note'),
      editorCallback: (editor) => {
        const all = findShareUrls(editor.getValue());
        if (!all.length) { new Notice(t('No share links found')); return; }
        this.restoreInEditor(editor, all);
      },
    });
  }

  /* 依當下情境決定要放哪些選單項目：沒東西可做就完全不出現，不吵。 */
  buildCleanMenu(menu, editor) {
    const opt = cleanOpt();
    const sel = editor.getSelection();
    let added = false;

    if (sel) {
      const r = cleanText(sel, opt);
      if (r.count) {
        added = true;
        menu.addItem((i) => i.setTitle(t('Clean links in selection ({{n}})', { n: r.count })).setIcon('eraser')
          .onClick(() => {
            editor.replaceSelection(r.text);
            new Notice(tn(r.count, 'Cleaned {{n}} link', 'Cleaned {{n}} links'));
          }));
      }
    } else {
      const hit = this.linkAtCursor(editor, opt);
      if (hit) {
        added = true;
        menu.addItem((i) => i.setTitle(t('Clean this link')).setIcon('eraser')
          .onClick(() => {
            editor.replaceRange(hit.cleaned, { line: hit.line, ch: hit.from }, { line: hit.line, ch: hit.to });
            new Notice(tn(1, 'Cleaned {{n}} link', 'Cleaned {{n}} links'));
          }));
      }
    }

    // 整篇：只在「還有別的地方可淨化」時才出現，避免跟上面那項重複
    const whole = cleanText(editor.getValue(), opt);
    if (whole.count && (!added || whole.count > 1)) {
      menu.addItem((i) => i.setTitle(t('Clean all links in this note ({{n}})', { n: whole.count })).setIcon('eraser')
        .onClick(() => this.cleanWholeNote(editor)));
    }

    /* 分享連結：追蹤碼在路徑裡，砍 query 完全無效，只能連網問出原始網址，
       所以獨立成一項並標明 needs network。 */
    if (this.settings.expandShareLinks !== false) {
      const scope = sel || editor.getLine(editor.getCursor().line) || '';
      const here = findShareUrls(scope);
      if (here.length) {
        menu.addItem((i) => i.setTitle(t('Restore original URL (needs network)')).setIcon('unfold-horizontal')
          .onClick(() => this.restoreInEditor(editor, here)));
      }
      const all = findShareUrls(editor.getValue());
      if (all.length > here.length) {
        menu.addItem((i) => i.setTitle(t('Restore all share links in this note ({{n}})', { n: all.length })).setIcon('unfold-horizontal')
          .onClick(() => this.restoreInEditor(editor, all)));
      }
    }
  }

  /* 游標所在的網址（且真的有東西可刪才回傳） */
  linkAtCursor(editor, opt) {
    const cur = editor.getCursor();
    const line = editor.getLine(cur.line) || '';
    CLEAN_URL_RE.lastIndex = 0;
    let m;
    while ((m = CLEAN_URL_RE.exec(line)) !== null) {
      const [url, tail] = splitUrlTrailing(m[0]);
      const from = m.index;
      const to = from + url.length;
      if (cur.ch < from || cur.ch > to + tail.length) continue;
      const cleaned = cleanUrl(url, opt);
      if (cleaned === url) return null;
      return { line: cur.line, from, to, cleaned };
    }
    return null;
  }

  /* 逐行改寫，用 transaction 一次送出 → 只算一步 undo，游標與捲動位置不動 */
  cleanWholeNote(editor) {
    const opt = cleanOpt();
    const changes = [];
    let count = 0;
    for (let ln = 0; ln < editor.lineCount(); ln++) {
      const src = editor.getLine(ln);
      if (src.indexOf('http') < 0) continue;
      const r = cleanText(src, opt);
      if (!r.count) continue;
      count += r.count;
      changes.push({ from: { line: ln, ch: 0 }, to: { line: ln, ch: src.length }, text: r.text });
    }
    if (!changes.length) { new Notice(t('No tracking parameters found')); return; }
    if (editor.transaction) editor.transaction({ changes });
    else changes.reverse().forEach((c) => editor.replaceRange(c.text, c.from, c.to));
    new Notice(tn(count, 'Cleaned {{n}} link', 'Cleaned {{n}} links'));
  }

  /** 把編輯器裡的分享連結全部還原成原始網址 */
  async restoreInEditor(editor, shares) {
    const pairs = [];
    for (const s of shares) {
      const full = await resolveShareUrl(s);
      if (full && full !== s) pairs.push([s, full]);
    }
    if (!pairs.length) return;

    const changes = [];
    let n = 0;
    for (let ln = 0; ln < editor.lineCount(); ln++) {
      const src = editor.getLine(ln);
      if (src.indexOf('/share/') < 0) continue;
      let next = src;
      for (const [s, full] of pairs) {
        if (next.indexOf(s) < 0) continue;
        n += next.split(s).length - 1;
        next = next.split(s).join(full);
      }
      if (next !== src) changes.push({ from: { line: ln, ch: 0 }, to: { line: ln, ch: src.length }, text: next });
    }
    if (!changes.length) return;

    if (editor.transaction) editor.transaction({ changes });
    else changes.reverse().forEach((c) => editor.replaceRange(c.text, c.from, c.to));
    new Notice(tn(n, 'Restored {{n}} share link', 'Restored {{n}} share links'));
  }

  /* 貼上時攔截：只在「確定不會弄壞別的貼上行為」時才出手。
     刻意放過的情況：
       • 已被別的外掛處理掉（defaultPrevented）
       • 剪貼簿有檔案／圖片
       • 剪貼簿同時有 text/html 且貼的不是單純一條網址
         → 那是從網頁複製的排版內容，要留給 Obsidian 的 HTML→Markdown 轉換 */
  onCleanPaste(evt, editor) {
    const s = this.settings;
    if (s.cleanLinks === false || s.cleanOnPaste === false) return;
    if (evt.defaultPrevented) return;
    const cd = evt.clipboardData;
    if (!cd) return;
    if (cd.files && cd.files.length) return;

    const text = cd.getData('text/plain');
    if (!text || text.indexOf('http') < 0) return;

    const types = Array.from(cd.types || []);
    const isBareUrl = /^\s*https?:\/\/\S+\s*$/.test(text);
    if (types.indexOf('text/html') >= 0 && !isBareUrl) return;

    const r = cleanText(text);
    const shares = s.expandShareLinks !== false ? findShareUrls(r.text) : [];
    if (!r.count && !shares.length) return;

    evt.preventDefault();
    editor.replaceSelection(r.text);
    if (r.count) new Notice(tn(r.count, 'Cleaned {{n}} link on paste', 'Cleaned {{n}} links on paste'));

    // 分享連結要連網才知道原始網址：先把文字貼進去（不讓使用者等），
    // 解析完再原地換掉。失敗就維持原樣，不會少東西。
    if (shares.length) this.restoreInEditor(editor, shares);
  }

  setupCanvasPatch() {
    // view → cleanup 函式，用來回收已關閉 Canvas 的 observer
    this._canvasObservers = new Map();

    const syncCanvasObservers = () => {
      // 1. 對目前開著的 Canvas 掛上 observer（已掛的會被 __lcpAttached 擋掉）
      this.app.workspace.getLeavesOfType('canvas').forEach((leaf) => {
        if (leaf.view) this.attachToCanvas(leaf.view);
      });
      // 2. 只回收「DOM 已脫離文件」的 observer。
      //    用 document.contains 判斷，而非「是否在分頁清單」——
      //    切換分頁時背景 Canvas 的 DOM 仍在文件中，不該回收、不該重掛載，
      //    這樣切分頁不會重新渲染卡片（修正 1.2.1 的重載感）。
      for (const [view, cleanup] of this._canvasObservers) {
        const root = view.canvas?.canvasEl || view.containerEl;
        if (!root || !root.isConnected) cleanup();
      }
    };

    this.registerEvent(this.app.workspace.on('layout-change', syncCanvasObservers));
    this.registerEvent(this.app.workspace.on('active-leaf-change', syncCanvasObservers));
    syncCanvasObservers();
  }

  attachToCanvas(view) {
    if (!view || !view.canvas || view.__lcpAttached) return;
    view.__lcpAttached = true;

    const root = view.canvas.canvasEl || view.containerEl;
    if (!root) return;

    const processAll = () => {
      try {
        view.canvas.nodes?.forEach((node) => this.processCanvasNode(node));
      } catch (e) {}
    };

    /* 單一 observer ＋ debounce：
       Canvas 平移縮放時會大量增刪節點內容（視野外節點虛擬化），
       不 debounce 的話每次變動都觸發全量掃描，卡片一多就拖垮效能 */
    let pending = null;
    const scheduleProcess = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        processAll();
      }, 120);
    };

    const obs = new MutationObserver(scheduleProcess);
    obs.observe(root, { childList: true, subtree: true });

    const cleanup = () => {
      obs.disconnect();
      if (pending) { clearTimeout(pending); pending = null; }
      view.__lcpAttached = false;
      this._canvasObservers.delete(view);
    };
    // 集中追蹤所有作用中的 Canvas observer，供 layout-change 時回收殭屍項
    this._canvasObservers.set(view, cleanup);
    // 插件卸載時一併清理
    this.register(cleanup);
    processAll();
  }

  /* 冪等修復：每次掃描時清除 webview、補回缺失的卡片。
     已有卡片的節點是 no-op，成本只有一次 querySelector */
  // 切換 YouTube 設定後，提示使用者重開 Canvas。
  // 不做即時 DOM 切換——重開時讀新設定走對路徑，100% 可靠、無半套狀態。
  notifyCanvasYouTubeChange() {
    const hasOpenCanvasWithYouTube = this.app.workspace
      .getLeavesOfType('canvas')
      .some((leaf) => {
        const view = leaf.view;
        if (!view || !view.canvas) return false;
        let found = false;
        view.canvas.nodes?.forEach((node) => {
          try {
            const data = node.getData?.();
            if (data && data.type === 'link' && isYouTubeUrl(data.url)) found = true;
          } catch (e) {}
        });
        return found;
      });
    if (hasOpenCanvasWithYouTube) {
      new Notice(t('YouTube display setting changed. Reopen the canvas to apply it.'));
    }
  }

  processCanvasNode(node) {
    try {
      const data = node.getData?.();
      if (!data || data.type !== 'link' || !data.url) return;

      const contentEl = node.contentEl
        || node.nodeEl?.querySelector('.canvas-node-content');
      if (!contentEl) return;

      // YouTube 且使用者選擇保留嵌入：不卡片化，維持原生 iframe 播放器
      if (isYouTubeUrl(data.url) && this.settings.youtubeCanvasEmbed) {
        const nodeEl = node.nodeEl || contentEl.closest('.canvas-node');
        if (nodeEl && nodeEl.classList) nodeEl.classList.remove('lcp-has-card');
        return;
      }

      const frames = contentEl.querySelectorAll('iframe, webview');
      frames.forEach((f) => {
        try { f.src = 'about:blank'; } catch (e) {}
        f.remove();
      });

      if (!contentEl.querySelector('.lcp-card')) {
        const url = data.url;
        // 標記節點：CSS 據此隱藏裸網址標籤（取代 has 偽類選擇器，效能較好）
        const nodeEl = node.nodeEl || contentEl.closest('.canvas-node');
        if (nodeEl && nodeEl.classList) nodeEl.classList.add('lcp-has-card');
        contentEl.textContent = '';

        // 一律先放骨架佔位（確保任何情況下節點都有可見內容，不會空白）
        const sk = createSkeleton(url);
        sk.classList.add('lcp-card--canvas');
        contentEl.appendChild(sk);

        const cached = getCachedMeta(url);
        const metaPromise = cached ? Promise.resolve(cached) : fetchMeta(url);
        metaPromise
          .then((meta) => renderCard(sk, url, meta, { canvas: true }))
          .catch((e) => {
            // renderCard 失敗也不留空白：退回最基本的網域卡
            try {
              const fallback = {
                title: hostOf(url), description: '', image: '', hostname: hostOf(url),
              };
              renderCard(sk, url, fallback, { canvas: true });
            } catch (e2) {}
            console.log('[LCP] canvas render failed:', e && e.message);
          });
      }
    } catch (e) {}
  }

}

class LinkCardSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName(t('Auto-insert Threads post text'))
      .setDesc(t('When pasting a Threads link in the editor, fetch the post text and insert it on the line below the link.'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.threadsPasteInsert)
          .onChange(async (value) => {
            this.plugin.settings.threadsPasteInsert = value;
            await this.plugin.saveData({
              cache: state.cache,
              settings: this.plugin.settings,
            });
          })
      );

    new Setting(containerEl)
      .setName(t('Embed YouTube in Canvas'))
      .setDesc(t('Keep the native embedded player for YouTube links on Canvas instead of showing a link card. Other links are unaffected.'))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.youtubeCanvasEmbed)
          .onChange(async (value) => {
            this.plugin.settings.youtubeCanvasEmbed = value;
            await this.plugin.saveData({
              cache: state.cache,
              settings: this.plugin.settings,
            });
            this.plugin.notifyCanvasYouTubeChange();
          })
      );

    /* ---- 淨化連結 ---- */
    const save = async () => {
      await this.plugin.saveData({ cache: state.cache, settings: this.plugin.settings });
    };

    new Setting(containerEl).setName(t('Clean links')).setHeading();

    new Setting(containerEl)
      .setName(t('Enable clean links'))
      .setDesc(t('Strips tracking parameters (utm_*, xmt, slof, fbclid, igsh, gclid…) from URLs. Everything else in the query string is kept, so functional parameters like YouTube\'s ?v= are never touched.'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.cleanLinks !== false)
          .onChange(async (value) => {
            this.plugin.settings.cleanLinks = value;
            await save();
            this.display();
          })
      );

    if (this.plugin.settings.cleanLinks === false) return;

    new Setting(containerEl)
      .setName(t('Clean links on paste'))
      .setDesc(t('Strips tracking parameters the moment you paste, so they never enter the note. Pasting rich content copied from a web page is left alone.'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.cleanOnPaste !== false)
          .onChange(async (value) => { this.plugin.settings.cleanOnPaste = value; await save(); })
      );

    new Setting(containerEl)
      .setName(t('Restore Threads / Instagram share links'))
      .setDesc(t('Share links like threads.com/share/XXXX hide the tracking code in the path, so it can only be removed by asking the site for the real post URL. This is the only part of clean links that uses the network.'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.expandShareLinks !== false)
          .onChange(async (value) => { this.plugin.settings.expandShareLinks = value; await save(); })
      );

    new Setting(containerEl)
      .setName(t('Extra parameters to remove'))
      .setDesc(t('Comma separated. Added to the built-in blacklist, e.g. my_ref, src_id'))
      .addText((text) => {
        text.setPlaceholder('my_ref, src_id')
          .setValue(this.plugin.settings.cleanExtra || '')
          .onChange(async (value) => { this.plugin.settings.cleanExtra = value; await save(); });
        text.inputEl.style.width = '240px';
      });

    new Setting(containerEl)
      .setName(t('Parameters to always keep'))
      .setDesc(t('Comma separated. Never removed, even if blacklisted. Wins over everything else.'))
      .addText((text) => {
        text.setPlaceholder('ref, source')
          .setValue(this.plugin.settings.cleanKeep || '')
          .onChange(async (value) => { this.plugin.settings.cleanKeep = value; await save(); });
        text.inputEl.style.width = '240px';
      });
  }
}

module.exports = LinkCardPlugin;
