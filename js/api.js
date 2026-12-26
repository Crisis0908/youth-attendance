/**
 * 2027 중고등부 출석부 API 통신 · 고유 코드 저장소 모듈 (v1.0.5)
 * - v1.0.5: 30초 무로딩 자동 갱신용 apiCheckVersion() 추가 · GET 캐시 비활성화
 */
import { CONFIG } from './config.js?v=1.0.0';

const { STORAGE_KEYS, EXPECTED_SERVICE } = CONFIG;

export function getGasUrl() {
    return (localStorage.getItem(STORAGE_KEYS.GAS_URL) || CONFIG.DEFAULT_GAS_URL || '').trim();
}

export function setGasUrl(url) {
    const clean = String(url || '').trim();
    if (!clean) {
        localStorage.removeItem(STORAGE_KEYS.GAS_URL);
        return;
    }
    localStorage.setItem(STORAGE_KEYS.GAS_URL, clean);
}

export function getRememberCode() {
    const saved = localStorage.getItem(STORAGE_KEYS.REMEMBER_CODE);
    return saved === null ? true : saved === 'true';
}

export function getAccessCode() {
    return (
        sessionStorage.getItem(STORAGE_KEYS.ACCESS_CODE_SESSION) ||
        localStorage.getItem(STORAGE_KEYS.ACCESS_CODE_LOCAL) ||
        ''
    ).trim();
}

export function setAccessCode(code, remember = getRememberCode()) {
    const clean = String(code || '').trim();
    if (!clean) {
        clearAccessCode();
        return;
    }
    sessionStorage.setItem(STORAGE_KEYS.ACCESS_CODE_SESSION, clean);
    localStorage.setItem(STORAGE_KEYS.REMEMBER_CODE, remember ? 'true' : 'false');
    if (remember) {
        localStorage.setItem(STORAGE_KEYS.ACCESS_CODE_LOCAL, clean);
    } else {
        localStorage.removeItem(STORAGE_KEYS.ACCESS_CODE_LOCAL);
    }
}

export function clearAccessCode() {
    sessionStorage.removeItem(STORAGE_KEYS.ACCESS_CODE_SESSION);
    localStorage.removeItem(STORAGE_KEYS.ACCESS_CODE_LOCAL);
}

function assertUrl(urlOverride) {
    const url = String(urlOverride || getGasUrl()).trim();
    if (!url) {
        throw new Error('Apps Script 웹 앱 URL(/exec)이 설정되지 않았습니다. [고급 서버 설정]을 확인해 주세요.');
    }
    if (url.includes('script.googleusercontent.com/macros/echo')) {
        throw new Error('임시 echo 주소가 아닌 배포 관리의 원본 /exec 주소를 입력해 주세요.');
    }
    return url;
}

function assertExpectedService(data) {
    if (data && data.service && data.service !== EXPECTED_SERVICE) {
        throw new Error('다른 출석부(예: 대학부) 서버 주소가 연결되어 있습니다. 중고등부 전용 /exec 주소를 확인해 주세요.');
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestGet(params, urlOverride) {
    const baseUrl = assertUrl(urlOverride);
    const qs = new URLSearchParams(params).toString();
    const sep = baseUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}${sep}${qs}`, {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store'
    });

    if (!res.ok) {
        throw new Error(`서버 응답 오류 (HTTP ${res.status})`);
    }

    let data;
    try {
        data = await res.json();
    } catch {
        throw new Error('서버 응답이 올바른 JSON이 아닙니다. 웹 앱 배포 권한(모든 사용자)을 확인해 주세요.');
    }

    if (!data.ok) {
        throw new Error(data.error || '요청 처리에 실패했습니다.');
    }
    assertExpectedService(data);
    return data;
}

async function requestPost(payload, maxRetries = 2) {
    const baseUrl = assertUrl();

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const res = await fetch(baseUrl, {
            method: 'POST',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ ...payload, code: getAccessCode() })
        });

        if (!res.ok) {
            throw new Error(`서버 응답 오류 (HTTP ${res.status})`);
        }

        let data;
        try {
            data = await res.json();
        } catch {
            throw new Error('저장 응답 파싱에 실패했습니다. 웹 앱 배포 상태를 확인해 주세요.');
        }

        if (data.ok) {
            return data;
        }

        const msg = String(data.error || '저장에 실패했습니다.');
        const isLockConflict = msg.includes('저장 중입니다') || msg.includes('잠시 후');
        if (isLockConflict && attempt < maxRetries) {
            await sleep(1500);
            continue;
        }
        throw new Error(msg);
    }
}

/* ============================================================================
 * 엔드포인트 래퍼 (Code.gs v1.2.2 1:1 매핑)
 * ========================================================================== */
export function apiPing(urlOverride) {
    return requestGet({ action: 'ping' }, urlOverride);
}

export function apiCheckVersion() {
    return requestGet({
        action: 'checkVersion',
        code: getAccessCode(),
        _t: String(Date.now())
    });
}

export function apiBootstrap(date) {
    const params = { action: 'bootstrap', code: getAccessCode() };
    if (date) params.date = date;
    return requestGet(params);
}

export function apiGetReport(date) {
    return requestGet({ action: 'getReport', code: getAccessCode(), date });
}

export function apiSaveAttendance({ session_id, session_meta, records }) {
    return requestPost({
        action: 'saveAttendance',
        session_id,
        session_meta,
        records
    });
}

export function apiAddGuest(member) {
    return requestPost({ action: 'addGuest', member });
}

export function apiSaveSession(session) {
    return requestPost({ action: 'saveSession', session });
}

export function apiFinalizeSession({ session_id, auto_mark_no_contact, session_meta }) {
    return requestPost({
        action: 'finalizeSession',
        session_id,
        auto_mark_no_contact,
        session_meta
    });
}

export function apiResetSession(session_id) {
    return requestPost({ action: 'resetSession', session_id });
}

export function apiUpsertMember(member) {
    return requestPost({ action: 'upsertMember', member });
}

export function apiUpsertReason(reason) {
    return requestPost({ action: 'upsertReason', reason });
}

export function apiUpsertTeacher(teacher) {
    return requestPost({ action: 'upsertTeacher', teacher });
}

export function apiSaveAwardConfig(award_config) {
    return requestPost({ action: 'saveAwardConfig', award_config });
}