/**
 * 2027 중고등부 출석부 메인 진입점 · 권한 라우팅 · 무로딩 30초 자동 갱신 · 1탭 강제 최신화 (v1.0.8)
 */
import { esc, getDayOfWeekKo, initTheme, nowKstStr, toggleTheme } from './config.js?v=1.0.0';
import {
    apiBootstrap,
    apiCheckVersion,
    apiFinalizeSession,
    apiPing,
    apiResetSession,
    apiSaveAttendance,
    apiSaveAwardConfig,
    apiSaveSession,
    clearAccessCode,
    getAccessCode,
    getGasUrl,
    getRememberCode,
    setAccessCode,
    setGasUrl
} from './api.js?v=1.0.6';
import {
    DEFAULT_AWARD_CONFIG,
    applyBootstrapData,
    getDirtyRecords,
    isMaster,
    isViewer,
    markSynced,
    state
} from './state.js?v=1.0.0';
import {
    getAllRegularStats,
    getLiveClassProgress,
    initCheckView,
    renderCheckView
} from './checkView.js?v=1.0.1';
import { initReportView, renderReportView } from './reportView.js?v=1.0.7';
import { initAdminView, openGuestModal, renderAdminView } from './adminView.js?v=1.0.0';

const AUTO_SYNC_INTERVAL_MS = 30000;
const VISIBILITY_COOLDOWN_MS = 10000;
const REFRESH_CTX_KEY = 'ym_2027_refresh_ctx';

let toastTimer = null;
let syncFlashTimer = null;
let autoSyncTimer = null;

let isConnected = false;
let isAuthSubmitting = false;
let isLoadingActive = false;
let isSilentChecking = false;
let isIntentionalReload = false;
let autoSyncSupported = true;
let lastKnownDataVersion = '';
let lastCheckTs = 0;

function formatTeacherHonorific(user) {
    const raw = String(user?.name || '').trim();
    if (!raw) return '선생님';
    if (raw.endsWith('선생님')) return raw;
    if (user?.role === 'VIEWER' && raw.includes('공용')) {
        return '임원·보조교사 선생님';
    }
    return `${raw} 선생님`;
}

/* ============================================================================
 * 공통 UI 헬퍼 (토스트 · 로딩 · 헤더 배지 · 동기화 시각 · 권한 가시성)
 * ========================================================================== */
function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}

function setLoading(isLoading, text = '구글 시트 동기화 중...') {
    isLoadingActive = Boolean(isLoading);
    const el = document.getElementById('loadingOverlay');
    const txt = document.getElementById('loadingText');
    if (txt) txt.textContent = text;
    if (el) el.classList.toggle('hidden', !isLoading);
}

function updateHeaderRoleBadge(connected) {
    isConnected = connected;
    const el = document.getElementById('headerRoleBadge');
    if (!el) return;

    if (!connected || !state.authUser) {
        el.textContent = '미연결';
        el.className = 'badge badge-muted';
        hideSyncBadge();
        return;
    }

    const u = state.authUser;
    const honorific = formatTeacherHonorific(u);
    if (u.role === 'MASTER_ADMIN') {
        el.textContent = `마스터 · ${honorific}`;
        el.className = 'badge badge-master';
    } else if (u.role === 'VIEWER') {
        el.textContent = `열람 전용 · ${honorific}`;
        el.className = 'badge badge-viewer';
    } else {
        el.textContent = `${u.assigned_class_name || u.assigned_class_id} · ${honorific}`;
        el.className = 'badge badge-ok';
    }
}

function hideSyncBadge() {
    const el = document.getElementById('headerSyncBadge');
    if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('is-updated');
}

function updateSyncBadge(justUpdated = false) {
    const el = document.getElementById('headerSyncBadge');
    if (!el || !isConnected) return;
    const hhmm = nowKstStr().slice(11, 16);
    el.textContent = `자동 ${hhmm}`;
    el.classList.remove('hidden');

    if (justUpdated) {
        el.classList.add('is-updated');
        clearTimeout(syncFlashTimer);
        syncFlashTimer = setTimeout(() => el.classList.remove('is-updated'), 2400);
    }
}

function applyRoleVisibility() {
    const master = isMaster();
    const viewer = isViewer();

    document.getElementById('tabBtnCheck')?.classList.toggle('hidden', viewer);
    document.getElementById('tabBtnReport')?.classList.remove('hidden');
    document.getElementById('tabBtnAdmin')?.classList.toggle('hidden', !master);

    document.getElementById('btnResetDate')?.classList.toggle('hidden', !master);
    document.getElementById('btnToggleSessionPanel')?.classList.toggle('hidden', !master);
    document.getElementById('btnFinalizeSession')?.classList.toggle('hidden', !master);
    document.getElementById('masterClassProgressCard')?.classList.toggle('hidden', !master);
    document.getElementById('masterAwardControlCard')?.classList.toggle('hidden', !master);

    if (viewer && state.activeTab !== 'report') {
        switchTab('report', true);
    } else if (!master && state.activeTab === 'admin') {
        switchTab('check', true);
    }
}

function switchTab(tabName, skipRender = false) {
    if (isViewer() && tabName !== 'report') tabName = 'report';
    if (!isMaster() && tabName === 'admin') tabName = 'check';

    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });

    if (skipRender) return;
    if (tabName === 'check') renderCheckView();
    if (tabName === 'report') renderReportView();
    if (tabName === 'admin') renderAdminView();
}

function renderAll(renderOpts = {}) {
    applyRoleVisibility();
    if (!isViewer()) renderCheckView();
    renderReportView(renderOpts);
    if (isMaster()) renderAdminView();
}

/* ============================================================================
 * 1탭 전체 최신 버전 강제 갱신 (기존 [새로고침] 버튼 통합 · v1.0.8)
 * ========================================================================== */
function consumeRefreshContext() {
    // 주소창에 남은 캐시 우회 파라미터(?_r=...)를 깔끔하게 제거
    try {
        const curUrl = new URL(window.location.href);
        if (curUrl.searchParams.has('_r')) {
            curUrl.searchParams.delete('_r');
            const cleanQs = curUrl.searchParams.toString();
            const cleanPath = curUrl.pathname + (cleanQs ? `?${cleanQs}` : '') + curUrl.hash;
            window.history.replaceState(null, '', cleanPath);
        }
    } catch {
        // URL 정리 실패 시 무시
    }

    try {
        const raw = sessionStorage.getItem(REFRESH_CTX_KEY);
        if (!raw) return null;
        sessionStorage.removeItem(REFRESH_CTX_KEY);
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function forceAppRefresh() {
    if (isLoadingActive || isAuthSubmitting) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showToast('인터넷 연결이 끊겨 있습니다. 연결 후 다시 새로고침해 주세요.');
        return;
    }

    if (state.dirtyIds.size > 0) {
        const ok = window.confirm(
            `아직 저장하지 않은 출석 체크 ${state.dirtyIds.size}명이 있습니다.\n` +
            `새로고침해도 임시저장은 유지되지만, 먼저 [우리 반 저장]을 권장합니다.\n` +
            `최신 버전으로 새로고침할까요?`
        );
        if (!ok) return;
    }

    try {
        sessionStorage.setItem(REFRESH_CTX_KEY, JSON.stringify({
            date: state.date,
            activeTab: state.activeTab,
            reportSubTab: state.reportSubTab,
            adminSubTab: state.adminSubTab
        }));
    } catch {
        // sessionStorage 불가 환경에서도 리로드는 정상 진행
    }

    isIntentionalReload = true;
    stopAutoSync(false);
    setLoading(true, '최신 버전 및 출석부 불러오는 중...');

    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('_r', String(Date.now()));
    window.location.replace(nextUrl.toString());
}

/* ============================================================================
 * 30초 무로딩 자동 갱신 엔진 (5대 일시정지 안전장치 포함)
 * ========================================================================== */
function isAwardDraftDirty() {
    if (!isMaster()) return false;
    const a = state.awardConfig || DEFAULT_AWARD_CONFIG;
    const b = state.awardConfigDraft || DEFAULT_AWARD_CONFIG;
    return (
        a.cutoff_date !== b.cutoff_date ||
        Number(a.perfect_max_late) !== Number(b.perfect_max_late) ||
        Number(a.regular_max_absent) !== Number(b.regular_max_absent) ||
        a.regular_late_mode !== b.regular_late_mode ||
        Number(a.regular_late_per_absent) !== Number(b.regular_late_per_absent)
    );
}

function hasOpenModal() {
    return document.querySelector('.modal-backdrop:not(.hidden)') !== null;
}

function isEditingFormControl() {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
        const type = String(active.type || 'text').toLowerCase();
        return !['checkbox', 'radio', 'button', 'submit'].includes(type);
    }
    return false;
}

function shouldPauseAutoSync(ignoreSilentInFlight = false) {
    if (!isConnected || !autoSyncSupported) return true;
    if (!getGasUrl() || !getAccessCode()) return true;
    if (document.hidden) return true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    if (isLoadingActive || isAuthSubmitting) return true;
    if (!ignoreSilentInFlight && isSilentChecking) return true;
    if (state.dirtyIds.size > 0) return true;
    if (state.sessionPanelOpen) return true;
    if (isAwardDraftDirty()) return true;
    if (hasOpenModal()) return true;
    if (isEditingFormControl()) return true;
    return false;
}

function startAutoSync() {
    stopAutoSync(false);
    if (!autoSyncSupported || !isConnected) return;
    autoSyncTimer = setInterval(() => {
        runSilentVersionCheck();
    }, AUTO_SYNC_INTERVAL_MS);
}

function stopAutoSync(hideBadge = true) {
    if (autoSyncTimer) {
        clearInterval(autoSyncTimer);
        autoSyncTimer = null;
    }
    if (hideBadge) hideSyncBadge();
}

async function runSilentVersionCheck() {
    if (shouldPauseAutoSync(false)) return;
    isSilentChecking = true;

    try {
        const verRes = await apiCheckVersion();
        lastCheckTs = Date.now();
        const serverVer = String(verRes.data_version || '');

        if (serverVer && serverVer !== lastKnownDataVersion) {
            if (shouldPauseAutoSync(true)) return;
            await loadDateData(state.date, { silent: true });
        } else {
            updateSyncBadge(false);
        }
    } catch (err) {
        const msg = String(err?.message || '');
        if (msg.includes('지원하지 않는 GET action')) {
            autoSyncSupported = false;
            stopAutoSync(true);
        } else if (msg.includes('코드') || msg.includes('일치하지')) {
            stopAutoSync(true);
            clearAccessCode();
            updateHeaderRoleBadge(false);
            showToast(msg);
            openAuthModal();
        }
    } finally {
        isSilentChecking = false;
    }
}

/* ============================================================================
 * 서버 데이터 로드 (일반 로드 · 무로딩 silent 로드 · 강제 새로고침 복귀 분리)
 * ========================================================================== */
async function loadDateData(targetDate, opts = {}) {
    const isSilent = Boolean(opts.silent);
    let data;

    try {
        if (!isSilent) {
            setLoading(true, `${targetDate} 출석부 불러오는 중...`);
        }
        data = await apiBootstrap(targetDate);
    } catch (err) {
        const errMsg = String(err?.message || '연결에 실패했습니다.');
        if (errMsg.includes('코드') || errMsg.includes('일치하지')) {
            stopAutoSync(true);
            clearAccessCode();
            updateHeaderRoleBadge(false);
            showToast(errMsg);
            if (!opts.skipOpenModalOnFail) openAuthModal();
        } else if (!isSilent) {
            updateHeaderRoleBadge(false);
            showToast(errMsg);
            if (!opts.skipOpenModalOnFail) openAuthModal();
        }
        if (!isSilent) setLoading(false);
        return false;
    }

    if (isSilent && (state.date !== targetDate || shouldPauseAutoSync(true))) {
        return false;
    }

    if (opts.codeToCommit) {
        setAccessCode(opts.codeToCommit.code, opts.codeToCommit.remember);
    }
    if (!isSilent) {
        closeAuthModal();
    }

    try {
        const prevRole = state.authUser?.role || '';
        const restored = applyBootstrapData(data);
        lastKnownDataVersion = String(data.data_version || lastKnownDataVersion);
        lastCheckTs = Date.now();
        autoSyncSupported = true;
        updateHeaderRoleBadge(true);

        if (!isSilent) {
            if (opts.isManualHardRefresh) {
                switchTab(state.activeTab, true);
            } else if (opts.isFreshLogin || prevRole !== state.authUser?.role) {
                state.activeTab = isViewer() ? 'report' : 'check';
                switchTab(state.activeTab, true);
            }
        }

        renderAll(isSilent ? { noAnim: true } : {});
        updateSyncBadge(isSilent);
        startAutoSync();

        if (!isSilent) {
            const honorific = formatTeacherHonorific(state.authUser);
            if (opts.isManualHardRefresh) {
                showToast(
                    restored > 0
                        ? `최신 버전으로 갱신 완료 · 미저장 기록 ${restored}명을 복원했습니다.`
                        : '최신 버전과 출석부 데이터를 불러왔습니다.'
                );
            } else if (restored > 0) {
                showToast(
                    opts.isFreshLogin
                        ? `${honorific} 환영합니다! 미저장 기록 ${restored}명을 복원했습니다.`
                        : `미저장 로컬 기록 ${restored}명을 복원했습니다. [우리 반 저장]을 눌러주세요.`
                );
            } else if (opts.isFreshLogin && !opts.suppressAutoWelcome) {
                showToast(`${honorific} 환영합니다!`);
            }
        }
    } catch (renderErr) {
        console.error('renderAll error:', renderErr);
        if (!isSilent) {
            showToast(`화면 표시 중 오류가 발생했습니다: ${renderErr.message}`);
        }
    } finally {
        if (!isSilent) setLoading(false);
    }

    return true;
}

/* ============================================================================
 * 출석 저장 · 마스터 최종 마감 · 날짜 초기화 · 시상 기준 저장
 * ========================================================================== */
async function syncAttendance() {
    if (isViewer()) return;

    const records = getDirtyRecords();
    const sessionMeta = {
        session_type: state.session.session_type,
        count_in_rate: state.session.count_in_rate,
        event_note: state.session.event_note
    };

    if (records.length === 0 && !isMaster()) {
        showToast('변경된 출석 기록이 없습니다.');
        return;
    }

    try {
        setLoading(true, '구글 시트에 저장 중...');
        if (records.length > 0) {
            await apiSaveAttendance({
                session_id: state.date,
                session_meta: isMaster() ? sessionMeta : undefined,
                records
            });
            markSynced();
        } else if (isMaster()) {
            await apiSaveSession({ ...state.session, ...sessionMeta, session_id: state.date });
        }

        const fresh = await apiBootstrap(state.date);
        applyBootstrapData(fresh);
        lastKnownDataVersion = String(fresh.data_version || lastKnownDataVersion);
        lastCheckTs = Date.now();
        renderAll();
        updateSyncBadge(false);
        showToast(
            records.length > 0
                ? `${records.length}명 출석·암송·참빛 기록이 저장되었습니다.`
                : '일정 정보가 저장되었습니다.'
        );
    } catch (err) {
        showToast(err.message);
    } finally {
        setLoading(false);
    }
}

function openFinalizeModal() {
    if (!isMaster()) return;

    const stats = getAllRegularStats();
    const progress = getLiveClassProgress();
    const isBreak = state.session.session_type === '휴회';
    const dayKo = getDayOfWeekKo(state.date);

    const summaryEl = document.getElementById('finalizeSummaryText');
    if (summaryEl) {
        summaryEl.innerHTML = `
      <strong>${esc(state.date)} (${esc(dayKo)}) · ${esc(state.session.session_type)}</strong><br />
      정시 ${stats.onTime}명 · 지각 ${stats.late}명 · 결석 ${stats.absent}명 · 암송 ${stats.mem}명 · 참빛 ${stats.chamvit}명
    `;
    }

    const classBox = document.getElementById('finalizeClassProgressBox');
    if (classBox) {
        const items = progress.classes.map((c) => {
            const icon = c.status === 'complete' ? '완료' : (c.status === 'partial' ? '일부' : '미입력');
            return `${esc(c.name)}(${c.checked_cnt}/${c.active_total}·${icon})`;
        });
        classBox.innerHTML = `
      <strong>8개 분반 입력 현황 (${progress.completed_classes_cnt}/${progress.total_classes}반 완료)</strong><br />
      <span class="muted">${items.join(' · ')}</span>
    `;
    }

    const hasIncomplete = !isBreak && progress.incomplete_class_names.length > 0;
    const warnBanner = document.getElementById('finalizeWarningBanner');
    const warnText = document.getElementById('finalizeWarningText');
    const warnChk = document.getElementById('finalizePendingConfirmChk');
    const confirmBtn = document.getElementById('btnConfirmFinalize');

    if (warnBanner) warnBanner.classList.toggle('hidden', !hasIncomplete);
    if (warnText && hasIncomplete) {
        const pendingPart = progress.pending_class_names.length
            ? `미입력 반: ${progress.pending_class_names.join(', ')}`
            : `미완료 반: ${progress.incomplete_class_names.join(', ')}`;
        warnText.textContent = `${pendingPart} — 그대로 마감하면 미체크 학생이 결석(연락X) 처리됩니다.`;
    }
    if (warnChk) warnChk.checked = false;
    if (confirmBtn) confirmBtn.disabled = hasIncomplete;

    const unmarkedInfo = document.getElementById('finalizeUnmarkedInfo');
    if (unmarkedInfo) {
        unmarkedInfo.textContent = stats.unmarked > 0
            ? `전체 활동 학생 ${stats.total}명 중 미체크 학생이 ${stats.unmarked}명 있습니다.`
            : `전체 활동 학생 ${stats.total}명 전원 체크가 완료되었습니다.`;
    }

    const autoCheck = document.getElementById('finalizeAutoMarkNoContact');
    if (autoCheck) {
        autoCheck.checked = !isBreak;
        autoCheck.disabled = isBreak;
    }

    const modal = document.getElementById('finalizeModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeFinalizeModal() {
    const modal = document.getElementById('finalizeModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

async function finalizeCurrentSession() {
    if (!isMaster()) return;
    const autoMark = document.getElementById('finalizeAutoMarkNoContact')?.checked ?? true;
    closeFinalizeModal();

    const sessionMeta = {
        session_type: state.session.session_type,
        count_in_rate: state.session.count_in_rate,
        event_note: state.session.event_note
    };

    try {
        setLoading(true, '주간 최종 마감 및 보고서 집계 중...');
        const dirtyRecords = getDirtyRecords();
        if (dirtyRecords.length > 0) {
            await apiSaveAttendance({
                session_id: state.date,
                session_meta: sessionMeta,
                records: dirtyRecords
            });
            markSynced();
        }

        const res = await apiFinalizeSession({
            session_id: state.date,
            auto_mark_no_contact: autoMark,
            session_meta: sessionMeta
        });

        const fresh = await apiBootstrap(state.date);
        applyBootstrapData(fresh);
        lastKnownDataVersion = String(fresh.data_version || res.data_version || lastKnownDataVersion);
        lastCheckTs = Date.now();
        state.reportSubTab = 'weekly';
        renderAll();
        updateSyncBadge(false);
        switchTab('report');
        showToast(`최종 마감 완료 (미체크 자동 결석 ${res.auto_marked_count}명 · Weekly_Summary 기록됨)`);
    } catch (err) {
        showToast(err.message);
    } finally {
        setLoading(false);
    }
}

function openResetModal() {
    if (!isMaster()) return;
    const logCount = Object.values(state.logsMap).filter((l) => l && l.attendance_status).length;
    const hasSummary = state.weeklySummaries.some((s) => s.session_id === state.date);
    const dirtyCount = state.dirtyIds.size;

    const summaryBox = document.getElementById('resetSummaryBox');
    if (summaryBox) {
        summaryBox.innerHTML = `
      <strong>대상 날짜: ${esc(state.date)} (${esc(state.session.session_type || '정규')})</strong><br />
      현재 기록: 출석 체크 ${logCount}명 · 주간 마감 보고서 ${hasSummary ? '1건' : '없음'}${dirtyCount > 0 ? ` · 미저장 ${dirtyCount}명` : ''}
    `;
    }

    const labelEl = document.getElementById('resetConfirmLabel');
    if (labelEl) labelEl.textContent = `${state.date} 기록만 삭제하는 것을 확인했습니다.`;

    const chk = document.getElementById('resetConfirmCheckbox');
    if (chk) chk.checked = false;

    const confirmBtn = document.getElementById('btnConfirmReset');
    if (confirmBtn) confirmBtn.disabled = true;

    const modal = document.getElementById('resetModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeResetModal() {
    const modal = document.getElementById('resetModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

async function executeResetSession() {
    if (!isMaster()) return;
    const targetDate = state.date;
    closeResetModal();

    try {
        setLoading(true, `${targetDate} 기록 초기화 중...`);
        const res = await apiResetSession(targetDate);
        markSynced();
        state.filterStatus = '전체';

        const fresh = await apiBootstrap(targetDate);
        applyBootstrapData(fresh);
        lastKnownDataVersion = String(fresh.data_version || res.data_version || lastKnownDataVersion);
        lastCheckTs = Date.now();
        renderAll();
        updateSyncBadge(false);
        showToast(`${targetDate} 초기화 완료 (로그 ${res.deleted_logs}건 · 보고서 ${res.deleted_summaries}건 삭제)`);
    } catch (err) {
        showToast(err.message);
    } finally {
        setLoading(false);
    }
}

async function handleSaveAwardConfig(draftCfg) {
    if (!isMaster()) return;
    try {
        setLoading(true, '시상 기준을 전체 교사 화면에 저장 중...');
        const res = await apiSaveAwardConfig(draftCfg);
        state.awardConfig = { ...res.award_config };
        state.awardConfigDraft = { ...res.award_config };
        if (res.data_version) {
            lastKnownDataVersion = String(res.data_version);
            lastCheckTs = Date.now();
        }
        renderReportView();
        updateSyncBadge(false);
        showToast('시상 기준과 집계 종료일이 전체 교사 화면에 저장되었습니다.');
    } catch (err) {
        showToast(err.message);
    } finally {
        setLoading(false);
    }
}

/* ============================================================================
 * 초간단 교사 코드 인증 모달
 * ========================================================================== */
function openAuthModal() {
    const codeInput = document.getElementById('inputAccessCode');
    const rememberChk = document.getElementById('chkRememberCode');
    const urlInput = document.getElementById('inputGasUrl');
    const advDetails = document.getElementById('advancedServerDetails');

    const currentUrl = getGasUrl();
    if (codeInput) {
        codeInput.value = getAccessCode();
        codeInput.type = 'password';
    }
    const visBtn = document.getElementById('btnToggleCodeVis');
    if (visBtn) visBtn.textContent = '보기';

    if (rememberChk) rememberChk.checked = getRememberCode();
    if (urlInput) urlInput.value = currentUrl;
    if (advDetails) advDetails.open = !currentUrl;

    const modal = document.getElementById('authModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeAuthModal() {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
    const modal = document.getElementById('authModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

/* ============================================================================
 * 앱 부트스트랩
 * ========================================================================== */
function initApp() {
    initTheme();

    const refreshCtx = consumeRefreshContext();
    if (refreshCtx) {
        if (refreshCtx.date) state.date = refreshCtx.date;
        if (refreshCtx.activeTab) state.activeTab = refreshCtx.activeTab;
        if (refreshCtx.reportSubTab) state.reportSubTab = refreshCtx.reportSubTab;
        if (refreshCtx.adminSubTab) state.adminSubTab = refreshCtx.adminSubTab;
    }

    document.getElementById('btnToggleTheme')?.addEventListener('click', () => {
        const next = toggleTheme();
        if (state.report) renderReportView();
        showToast(next === 'dark' ? '다크 모드로 전환되었습니다.' : '라이트 모드로 전환되었습니다.');
    });

    document.querySelector('.tab-bar')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (btn && !btn.classList.contains('hidden')) {
            switchTab(btn.dataset.tab);
        }
    });

    document.getElementById('btnOpenAuth')?.addEventListener('click', openAuthModal);
    document.getElementById('btnRefresh')?.addEventListener('click', forceAppRefresh);

    document.getElementById('btnToggleCodeVis')?.addEventListener('click', () => {
        const input = document.getElementById('inputAccessCode');
        const btn = document.getElementById('btnToggleCodeVis');
        if (!input || !btn) return;
        const isHidden = input.type === 'password';
        input.type = isHidden ? 'text' : 'password';
        btn.textContent = isHidden ? '숨김' : '보기';
    });

    document.getElementById('btnClearSavedCode')?.addEventListener('click', () => {
        stopAutoSync(true);
        clearAccessCode();
        const input = document.getElementById('inputAccessCode');
        if (input) input.value = '';
        updateHeaderRoleBadge(false);
        showToast('이 기기에 저장된 교사 코드가 삭제되었습니다.');
    });

    document.getElementById('btnCloseAuthModal')?.addEventListener('click', () => {
        if (isConnected) closeAuthModal();
        else showToast('먼저 교사 고유 코드를 입력해 접속해 주세요.');
    });

    document.getElementById('authModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'authModal' && isConnected) closeAuthModal();
    });

    document.getElementById('btnTestPing')?.addEventListener('click', async () => {
        const url = (document.getElementById('inputGasUrl')?.value || '').trim();
        try {
            setLoading(true, '중고등부 서버 연결 확인 중...');
            const res = await apiPing(url);
            showToast(`중고등부 서버 연결 성공 (v${res.version} · ${res.server_time})`);
        } catch (err) {
            showToast(err.message);
        } finally {
            setLoading(false);
        }
    });

    document.getElementById('authForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isAuthSubmitting) return;
        isAuthSubmitting = true;
        const submitBtn = document.getElementById('btnAuthSubmit');
        if (submitBtn) submitBtn.disabled = true;

        try {
            const urlVal = (document.getElementById('inputGasUrl')?.value || '').trim();
            const codeVal = (document.getElementById('inputAccessCode')?.value || '').trim();
            const rememberVal = document.getElementById('chkRememberCode')?.checked ?? true;

            if (urlVal) setGasUrl(urlVal);
            setAccessCode(codeVal, false);

            const ok = await loadDateData(state.date, {
                skipOpenModalOnFail: true,
                isFreshLogin: true,
                suppressAutoWelcome: true,
                codeToCommit: { code: codeVal, remember: rememberVal }
            });

            if (ok) {
                const honorific = formatTeacherHonorific(state.authUser);
                showToast(
                    rememberVal
                        ? `${honorific} 환영합니다!`
                        : `${honorific} 환영합니다! (현재 세션만 유지)`
                );
            } else {
                const input = document.getElementById('inputAccessCode');
                if (input) {
                    input.value = '';
                    input.focus();
                }
            }
        } finally {
            isAuthSubmitting = false;
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    document.getElementById('btnCloseFinalizeModal')?.addEventListener('click', closeFinalizeModal);
    document.getElementById('btnCancelFinalize')?.addEventListener('click', closeFinalizeModal);
    document.getElementById('finalizePendingConfirmChk')?.addEventListener('change', (e) => {
        const btn = document.getElementById('btnConfirmFinalize');
        if (btn) btn.disabled = !e.target.checked;
    });
    document.getElementById('btnConfirmFinalize')?.addEventListener('click', finalizeCurrentSession);
    document.getElementById('finalizeModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'finalizeModal') closeFinalizeModal();
    });

    document.getElementById('btnCloseResetModal')?.addEventListener('click', closeResetModal);
    document.getElementById('btnCancelReset')?.addEventListener('click', closeResetModal);
    document.getElementById('resetConfirmCheckbox')?.addEventListener('change', (e) => {
        const btn = document.getElementById('btnConfirmReset');
        if (btn) btn.disabled = !e.target.checked;
    });
    document.getElementById('btnConfirmReset')?.addEventListener('click', executeResetSession);
    document.getElementById('resetModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'resetModal') closeResetModal();
    });

    initCheckView({
        onDateChange: (d) => loadDateData(d),
        onSync: syncAttendance,
        onOpenFinalizeModal: openFinalizeModal,
        onOpenResetModal: openResetModal,
        onOpenGuestModal: openGuestModal,
        onToast: showToast
    });

    initReportView({
        onDateChange: (d) => loadDateData(d),
        onSaveAwardConfig: handleSaveAwardConfig,
        onToast: showToast
    });

    initAdminView({
        onDataChanged: renderAll,
        setLoading,
        onToast: showToast
    });

    // 백그라운드 복귀 및 네트워크 복구 시 즉시 무로딩 변경 확인
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && isConnected && Date.now() - lastCheckTs >= VISIBILITY_COOLDOWN_MS) {
            runSilentVersionCheck();
        }
    });

    window.addEventListener('online', () => {
        if (isConnected) runSilentVersionCheck();
    });

    window.addEventListener('beforeunload', (e) => {
        if (!isIntentionalReload && state.dirtyIds.size > 0) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    if (getGasUrl() && getAccessCode()) {
        loadDateData(state.date, {
            isFreshLogin: !refreshCtx,
            isManualHardRefresh: Boolean(refreshCtx)
        });
    } else {
        openAuthModal();
    }
}

document.addEventListener('DOMContentLoaded', initApp);