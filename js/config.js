/**
 * 2027 중고등부 출석부 공통 설정 · 유틸리티 (v1.0.0)
 * - 대학부 앱과 localStorage / sessionStorage 키 완전 격리 (ym_2027_ 접두사)
 */

export const CONFIG = {
    // ★ 1단계에서 배포한 중고등부 Apps Script 원본 /exec 주소를 아래 따옴표 안에 입력하세요.
    DEFAULT_GAS_URL: 'https://script.google.com/macros/s/AKfycbwwTaBB0mnh5v-3IY4lgKCXyXXYg0WHt7QQcIr0vwviaYM0ncuXZZ5jZyfHDYa4HuArPw/exec',
    EXPECTED_SERVICE: 'youth-attendance-api',
    REGIME_START_DATE: '2027-01-03',
    DEFAULT_LATE_TIME: '09:00',
    STORAGE_KEYS: {
        GAS_URL: 'ym_2027_gas_url',
        ACCESS_CODE_SESSION: 'ym_2027_code_session',
        ACCESS_CODE_LOCAL: 'ym_2027_code_local',
        REMEMBER_CODE: 'ym_2027_remember_code',
        THEME: 'ym_2027_theme',
        DRAFT_PREFIX: 'ym_2027_draft_'
    },
    CLASSES: [
        { class_id: 'M-B1', division: '중등반', name: '중등 형제1반', short_name: '형제1반', gender: '형제', order: 1 },
        { class_id: 'M-B2', division: '중등반', name: '중등 형제2반', short_name: '형제2반', gender: '형제', order: 2 },
        { class_id: 'M-S1', division: '중등반', name: '중등 자매1반', short_name: '자매1반', gender: '자매', order: 3 },
        { class_id: 'M-S2', division: '중등반', name: '중등 자매2반', short_name: '자매2반', gender: '자매', order: 4 },
        { class_id: 'H-B1', division: '고등반', name: '고등 형제1반', short_name: '형제1반', gender: '형제', order: 5 },
        { class_id: 'H-B2', division: '고등반', name: '고등 형제2반', short_name: '형제2반', gender: '형제', order: 6 },
        { class_id: 'H-S1', division: '고등반', name: '고등 자매1반', short_name: '자매1반', gender: '자매', order: 7 },
        { class_id: 'H-S2', division: '고등반', name: '고등 자매2반', short_name: '자매2반', gender: '자매', order: 8 }
    ]
};

export const CLASS_MAP = {};
CONFIG.CLASSES.forEach((c) => {
    CLASS_MAP[c.class_id] = c;
});

export function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function getClassInfo(classId) {
    return CLASS_MAP[String(classId || '').trim()] || null;
}

export function getClassName(classId) {
    const info = getClassInfo(classId);
    return info ? info.name : String(classId || '');
}

export function getDivisionTagClass(division) {
    return division === '고등반' ? 'tag-div-high' : 'tag-div-middle';
}

export function getClassTagClass(classId) {
    const cid = String(classId || '').trim();
    if (cid.startsWith('M-B')) return 'tag-cls-mb';
    if (cid.startsWith('M-S')) return 'tag-cls-ms';
    if (cid.startsWith('H-B')) return 'tag-cls-hb';
    if (cid.startsWith('H-S')) return 'tag-cls-hs';
    return '';
}

/* ============================================================================
 * 테마 전환 (라이트 / 다크)
 * ========================================================================== */
function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    const btn = document.getElementById('btnToggleTheme');
    if (btn) btn.textContent = next === 'dark' ? '라이트 모드' : '다크 모드';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', next === 'dark' ? '#072831' : '#0f4c5c');
    return next;
}

export function initTheme() {
    const saved = localStorage.getItem(CONFIG.STORAGE_KEYS.THEME) || 'light';
    return applyTheme(saved);
}

export function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem(CONFIG.STORAGE_KEYS.THEME, next);
    return applyTheme(next);
}

/* ============================================================================
 * KST 날짜 · 요일 · 기준 주일 유틸리티
 * ========================================================================== */
function getKstParts(dateObj = new Date()) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
    const parts = {};
    fmt.formatToParts(dateObj).forEach((p) => {
        if (p.type !== 'literal') parts[p.type] = p.value;
    });
    if (parts.hour === '24') parts.hour = '00';
    return parts;
}

export function todayKstStr() {
    const p = getKstParts();
    return `${p.year}-${p.month}-${p.day}`;
}

export function nowKstStr() {
    const p = getKstParts();
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function getDayOfWeekKo(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return '';
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return ['일', '월', '화', '수', '목', '금', '토'][dt.getDay()] || '';
}

export function getQuarter(dateStr) {
    const parts = String(dateStr || '').split('-');
    if (parts.length !== 3) return '';
    const month = parseInt(parts[1], 10);
    if (isNaN(month)) return '';
    return `${parts[0]}-Q${Math.ceil(month / 3)}`;
}

// 2027-01-03 이전에는 2027-01-03, 이후 월요일 접속 시 직전 주일(마감 편의), 화~일은 당일/다가오는 주일 반환
export function getDefaultSundayKst() {
    const today = todayKstStr();
    if (today < CONFIG.REGIME_START_DATE) return CONFIG.REGIME_START_DATE;

    const [y, m, d] = today.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const day = dt.getDay(); // 0=일, 1=월, ..., 6=토
    if (day === 1) {
        dt.setDate(dt.getDate() - 1);
    } else if (day > 1) {
        dt.setDate(dt.getDate() + (7 - day));
    }
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

export function isAfterLateTime(timeStr) {
    const clean = String(timeStr || CONFIG.DEFAULT_LATE_TIME).trim();
    const [hh, mm] = clean.split(':').map(Number);
    if (isNaN(hh) || isNaN(mm)) return false;
    const p = getKstParts();
    const nowMins = Number(p.hour) * 60 + Number(p.minute);
    return nowMins >= hh * 60 + mm;
}

/* ============================================================================
 * 한국어 초성 검색 · 학년/기본 정렬
 * ========================================================================== */
const CHOSEONG_LIST = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ',
    'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'
];

function extractChoseong(str) {
    let out = '';
    for (const ch of String(str || '')) {
        const code = ch.charCodeAt(0);
        if (code >= 0xac00 && code <= 0xd7a3) {
            out += CHOSEONG_LIST[Math.floor((code - 0xac00) / 588)];
        } else {
            out += ch;
        }
    }
    return out;
}

export function matchesKoreanQuery(target, query) {
    const q = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!q) return true;
    const src = String(target || '').toLowerCase().replace(/\s+/g, '');
    if (src.includes(q)) return true;
    const cho = extractChoseong(src);
    return cho.includes(q);
}

export function parseGradeRank(grade) {
    const s = String(grade || '').replace(/\s+/g, '');
    const mid = s.match(/중([1-3])/);
    if (mid) return Number(mid[1]); // 1, 2, 3
    const high = s.match(/고([1-3])/);
    if (high) return 3 + Number(high[1]); // 4, 5, 6
    const num = s.match(/(\d+)/);
    if (num) return 10 + Number(num[1]);
    return 99;
}

export function sortMembers(list, mode = 'order_asc') {
    const copied = [...(list || [])];
    return copied.sort((a, b) => {
        if (mode === 'name_asc') {
            const cmp = String(a.name || '').localeCompare(String(b.name || ''), 'ko');
            if (cmp !== 0) return cmp;
            return (Number(a.sort_order) || 999) - (Number(b.sort_order) || 999);
        }
        if (mode === 'grade_asc') {
            const ga = parseGradeRank(a.grade);
            const gb = parseGradeRank(b.grade);
            if (ga !== gb) return ga - gb;
            const cmp = String(a.name || '').localeCompare(String(b.name || ''), 'ko');
            if (cmp !== 0) return cmp;
            return (Number(a.sort_order) || 999) - (Number(b.sort_order) || 999);
        }
        // 기본순: 반/등록 정렬 순서
        const oa = Number(a.sort_order) || 999;
        const ob = Number(b.sort_order) || 999;
        if (oa !== ob) return oa - ob;
        return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
}