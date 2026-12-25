/**
 * 2027 중고등부 출석부 전역 상태 · 로컬 임시저장 관리 (v1.0.0)
 */
import { CONFIG, getClassInfo, getDefaultSundayKst, getQuarter, nowKstStr } from './config.js?v=1.0.0';

export const DEFAULT_AWARD_CONFIG = {
    cutoff_date: '2027-12-26',
    perfect_max_late: 2,
    regular_max_absent: 3,
    regular_late_mode: 'ignore', // 'ignore' | 'add_to_absent' | 'convert'
    regular_late_per_absent: 3,
    updated_at: '',
    updated_by: ''
};

export const state = {
    apiVersion: '',
    authUser: null, // { teacher_id, name, title, role, assigned_class_id, assigned_class_name }
    classes: [...CONFIG.CLASSES],
    date: getDefaultSundayKst(),
    session: {
        session_id: getDefaultSundayKst(),
        quarter: getQuarter(getDefaultSundayKst()),
        session_type: '정규',
        count_in_rate: true,
        event_note: '',
        finalized_at: ''
    },
    members: [],
    reasons: [],
    teachers: [],        // MASTER_ADMIN 전용 (access_code 포함)
    teachersPublic: [],  // 일반/열람 교사용 (access_code 제외)
    sessions: [],
    weeklySummaries: [],
    allLogsCompact: [],
    classProgress: null,
    report: null,
    logsMap: {},
    dirtyIds: new Set(),

    // 서버 저장 시상 기준 & 마스터 실시간 미리보기 초안
    awardConfig: { ...DEFAULT_AWARD_CONFIG },
    awardConfigDraft: { ...DEFAULT_AWARD_CONFIG },

    // 화면 탭 & 필터 상태
    activeTab: 'check',

    // Tab 1: 출석체크
    masterScope: 'my', // 'my' | 'all'
    checkDivision: '전체',
    checkClassId: '전체',
    filterStatus: '전체',
    sortMode: 'order_asc',
    searchQuery: '',
    showInactive: false,
    sessionPanelOpen: false,
    autoLate: false, // 중고등부 기본 OFF (수동 출석/지각 선택)
    lateTime: CONFIG.DEFAULT_LATE_TIME,

    // Tab 2: 리포트 · 시상
    reportSubTab: 'weekly', // 'weekly' | 'personal'
    reportPreviewMode: 'summary', // 'summary' | 'detail'
    trendRange: 8,
    pngForceLight: true,
    personalPeriodUnit: 'year', // 'year' | 'quarter' | 'month'
    personalPeriodValue: '2027',
    personalDivision: '전체',
    personalClassId: '전체',
    personalSort: 'award_tier',
    personalSearch: '',
    personalShowInactive: false,

    // Tab 3: 마스터 관리
    adminSubTab: 'members', // 'members' | 'reasons' | 'teachers'
    adminMemberFilter: '전체',
    adminClassFilter: '전체',
    adminMemberSearch: ''
};

/* ============================================================================
 * 권한 · 분반 헬퍼
 * ========================================================================== */
export function isMaster() {
    return state.authUser?.role === 'MASTER_ADMIN';
}

export function isViewer() {
    return state.authUser?.role === 'VIEWER';
}

export function isClassTeacher() {
    return state.authUser?.role === 'CLASS_TEACHER';
}

export function getMyClassId() {
    return String(state.authUser?.assigned_class_id || '').trim();
}

export function getEffectiveClassInfo(classId) {
    const cid = String(classId || '').trim();
    return (state.classes || []).find((c) => c.class_id === cid) || getClassInfo(cid);
}

/* ============================================================================
 * 계정·날짜별 격리 로컬 임시저장 (Draft)
 * ========================================================================== */
function draftKey(date) {
    const tid = state.authUser?.teacher_id || 'anon';
    return `${CONFIG.STORAGE_KEYS.DRAFT_PREFIX}${tid}_${date}`;
}

export function saveLocalDraft() {
    if (!state.date || !state.authUser || isViewer()) return;
    const dirtyPayload = {};
    state.dirtyIds.forEach((id) => {
        if (state.logsMap[id]) dirtyPayload[id] = state.logsMap[id];
    });
    if (Object.keys(dirtyPayload).length === 0) {
        localStorage.removeItem(draftKey(state.date));
        return;
    }
    localStorage.setItem(draftKey(state.date), JSON.stringify({
        saved_at: nowKstStr(),
        records: dirtyPayload
    }));
}

export function loadLocalDraft(date) {
    try {
        const raw = localStorage.getItem(draftKey(date));
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function clearLocalDraft(date) {
    localStorage.removeItem(draftKey(date));
}

/* ============================================================================
 * Bootstrap 데이터 반영 · 로그 수정
 * ========================================================================== */
export function applyBootstrapData(data) {
    state.apiVersion = data.api_version || '';
    state.authUser = data.auth_user || null;
    state.classes = Array.isArray(data.classes) && data.classes.length ? data.classes : [...CONFIG.CLASSES];
    state.date = data.date || state.date;
    state.session = data.session || {
        session_id: state.date,
        quarter: getQuarter(state.date),
        session_type: '정규',
        count_in_rate: true,
        event_note: '',
        finalized_at: ''
    };
    state.members = data.members || [];
    state.reasons = data.reasons || [];
    state.teachers = Array.isArray(data.teachers) ? data.teachers : [];
    state.teachersPublic = Array.isArray(data.teachers_public) ? data.teachers_public : [];
    state.sessions = data.sessions || [];
    state.weeklySummaries = data.weekly_summaries || [];
    state.allLogsCompact = Array.isArray(data.all_logs_compact) ? data.all_logs_compact : [];
    state.classProgress = data.class_progress || null;
    state.report = data.report || null;

    const incomingCfg = { ...DEFAULT_AWARD_CONFIG, ...(data.award_config || {}) };
    state.awardConfig = incomingCfg;
    state.awardConfigDraft = { ...incomingCfg };

    state.logsMap = {};
    (data.logs || []).forEach((log) => {
        state.logsMap[log.member_id] = { ...log };
    });
    state.dirtyIds.clear();

    let restoredCount = 0;
    if (!isViewer()) {
        const draft = loadLocalDraft(state.date);
        if (draft && draft.records) {
            const myCid = getMyClassId();
            const memberMap = {};
            state.members.forEach((m) => { memberMap[m.member_id] = m; });

            Object.entries(draft.records).forEach(([memberId, rec]) => {
                const m = memberMap[memberId];
                if (!m) return;
                // 분반 교사는 본인 담당 반 로컬 초안만 복원
                if (!isMaster() && m.class_id !== myCid) return;
                state.logsMap[memberId] = { ...rec };
                state.dirtyIds.add(memberId);
                restoredCount++;
            });
        }
    }
    return restoredCount;
}

export function setMemberLog(memberId, patch) {
    const checkedBy = state.authUser?.name || '교사';
    const member = state.members.find((m) => m.member_id === memberId);
    const prev = state.logsMap[memberId] || {
        log_key: `${state.date}_${memberId}`,
        session_id: state.date,
        member_id: memberId,
        class_id_snapshot: member ? member.class_id : '',
        attendance_status: '',
        memorization: false,
        chamvit: false,
        reason_id: '',
        reason_label: '',
        reason_detail: '',
        checked_at: '',
        checked_by: checkedBy
    };

    const next = {
        ...prev,
        ...patch,
        session_id: state.date,
        member_id: memberId,
        class_id_snapshot: member ? member.class_id : prev.class_id_snapshot,
        checked_at: nowKstStr(),
        checked_by: checkedBy
    };

    // 출석 상태에서는 결석 사유 ID/라벨만 비우고 특이사항 reason_detail은 보존
    if (next.attendance_status === '출석') {
        next.reason_id = '';
        next.reason_label = '';
    }

    state.logsMap[memberId] = next;
    state.dirtyIds.add(memberId);
    saveLocalDraft();
    return next;
}

export function getDirtyRecords() {
    const validStatuses = new Set(['출석', '지각', '결석']);
    const myCid = getMyClassId();
    const memberMap = {};
    state.members.forEach((m) => { memberMap[m.member_id] = m; });

    const out = [];
    state.dirtyIds.forEach((memberId) => {
        const rec = state.logsMap[memberId];
        const m = memberMap[memberId];
        if (!rec || !m || !validStatuses.has(rec.attendance_status)) return;
        // 클라이언트 1차 격리 (백엔드에서도 2차 검증)
        if (!isMaster() && m.class_id !== myCid) return;

        out.push({
            member_id: rec.member_id,
            attendance_status: rec.attendance_status,
            memorization: Boolean(rec.memorization),
            chamvit: Boolean(rec.chamvit),
            reason_id: rec.reason_id || '',
            reason_label: rec.reason_label || '',
            reason_detail: rec.reason_detail || '',
            checked_at: rec.checked_at || nowKstStr()
        });
    });
    return out;
}

export function markSynced() {
    state.dirtyIds.clear();
    clearLocalDraft(state.date);
}

export function getReasonById(reasonId) {
    return state.reasons.find((r) => r.reason_id === reasonId) || null;
}

export function getActiveReasons() {
    return state.reasons.filter((r) => r.active);
}

export function resetAwardDraftFromSaved() {
    state.awardConfigDraft = { ...state.awardConfig };
}