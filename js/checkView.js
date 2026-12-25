/**
 * 2027 중고등부 출석부 TAB 1: 분반 출석체크 · 8반 현황판 · 사유 모달 (v1.0.0)
 */
import {
    esc,
    getClassTagClass,
    getDayOfWeekKo,
    getDivisionTagClass,
    isAfterLateTime,
    matchesKoreanQuery,
    sortMembers
} from './config.js?v=1.0.0';
import {
    getActiveReasons,
    getEffectiveClassInfo,
    getMyClassId,
    getReasonById,
    isMaster,
    isViewer,
    setMemberLog,
    state
} from './state.js?v=1.0.0';

let modalMemberId = null;
let selectedReasonId = '';
let callbacks = {};

export function initCheckView(handlers) {
    callbacks = handlers || {};

    // 날짜 변경
    document.getElementById('sessionDate')?.addEventListener('change', (e) => {
        if (e.target.value && callbacks.onDateChange) {
            callbacks.onDateChange(e.target.value);
        }
    });

    // 마스터 전용 일정 설정 서랍 토글
    document.getElementById('btnToggleSessionPanel')?.addEventListener('click', () => {
        if (!isMaster()) return;
        state.sessionPanelOpen = !state.sessionPanelOpen;
        renderSessionBar();
    });

    // 마스터 전용 날짜 초기화
    document.getElementById('btnResetDate')?.addEventListener('click', () => {
        if (!isMaster()) return;
        if (callbacks.onOpenResetModal) callbacks.onOpenResetModal();
    });

    // 일정 메타 입력 (마스터 전용)
    const sessionTypeEl = document.getElementById('sessionType');
    const countInRateEl = document.getElementById('sessionCountInRate');
    const sessionNoteEl = document.getElementById('sessionNote');

    sessionTypeEl?.addEventListener('change', () => {
        if (!isMaster()) return;
        state.session.session_type = sessionTypeEl.value;
        state.session.count_in_rate = sessionTypeEl.value === '정규';
        if (countInRateEl) countInRateEl.checked = state.session.count_in_rate;
        renderSessionBar();
    });

    countInRateEl?.addEventListener('change', () => {
        if (!isMaster()) return;
        state.session.count_in_rate = countInRateEl.checked;
        renderSessionBar();
    });

    sessionNoteEl?.addEventListener('input', () => {
        if (!isMaster()) return;
        state.session.event_note = sessionNoteEl.value;
        renderSessionBar();
    });

    const autoLateEl = document.getElementById('autoLateToggle');
    const lateTimeEl = document.getElementById('lateTimeInput');
    autoLateEl?.addEventListener('change', () => {
        state.autoLate = autoLateEl.checked;
        renderSessionBar();
    });
    lateTimeEl?.addEventListener('change', () => {
        state.lateTime = lateTimeEl.value || '09:00';
        renderSessionBar();
    });

    // 마스터 전용: 내 반만 / 전체 8개 반 전환
    document.getElementById('masterScopeGroup')?.addEventListener('click', (e) => {
        if (!isMaster()) return;
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.masterScope = btn.dataset.scope === 'all' ? 'all' : 'my';
        if (state.masterScope === 'my') {
            state.checkDivision = '전체';
            state.checkClassId = '전체';
        }
        renderCheckView();
    });

    // 마스터 전용: 8개 반 현황판 타일 클릭 시 해당 반으로 즉시 이동(대리 체크 편의)
    document.getElementById('masterClassProgressGrid')?.addEventListener('click', (e) => {
        if (!isMaster()) return;
        const tile = e.target.closest('.cls-prog-tile');
        if (!tile) return;
        const cid = tile.dataset.classId;
        if (!cid) return;

        if (cid === getMyClassId() && state.masterScope === 'my') {
            state.masterScope = 'all';
            state.checkDivision = '전체';
            state.checkClassId = '전체';
        } else if (state.masterScope === 'all' && state.checkClassId === cid) {
            state.checkClassId = '전체';
        } else {
            state.masterScope = 'all';
            state.checkDivision = '전체';
            state.checkClassId = cid;
        }
        renderCheckView();
    });

    // 실시간 상태 카운터 필터
    document.getElementById('liveStatsStrip')?.addEventListener('click', (e) => {
        const pill = e.target.closest('.stat-pill');
        if (!pill) return;
        const target = pill.dataset.statusFilter;
        state.filterStatus = state.filterStatus === target ? '전체' : target;
        renderCheckView();
    });

    document.getElementById('btnClearStatusFilter')?.addEventListener('click', () => {
        state.filterStatus = '전체';
        renderCheckView();
    });

    // 마스터 전체보기 시 부서/분반 필터
    document.getElementById('checkDivisionFilter')?.addEventListener('click', (e) => {
        if (!isMaster()) return;
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.checkDivision = btn.dataset.division || '전체';
        state.checkClassId = '전체';
        renderCheckView();
    });

    document.getElementById('checkClassSelect')?.addEventListener('change', (e) => {
        if (!isMaster()) return;
        state.checkClassId = e.target.value || '전체';
        if (state.checkClassId !== '전체') {
            const info = getEffectiveClassInfo(state.checkClassId);
            if (info) state.checkDivision = info.division;
        }
        renderCheckView();
    });

    // 정렬 · 검색 · 비활성/새친구 토글 · 새친구 추가
    document.getElementById('sortOrderGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.sortMode = btn.dataset.sort || 'order_asc';
        renderCheckView();
    });

    document.getElementById('memberSearchInput')?.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        renderMemberCards();
    });

    document.getElementById('showInactiveToggle')?.addEventListener('change', (e) => {
        state.showInactive = e.target.checked;
        renderMemberCards();
    });

    document.getElementById('btnAddGuest')?.addEventListener('click', () => {
        if (isViewer()) return;
        if (callbacks.onOpenGuestModal) callbacks.onOpenGuestModal();
    });

    // 학생 카드 원탭 클릭 위임 (출석 3상태 + 암송/참빛 2토글 + 사유/메모)
    document.getElementById('memberCardList')?.addEventListener('click', (e) => {
        if (isViewer()) return;
        const card = e.target.closest('.member-card');
        if (!card) return;
        const memberId = card.dataset.memberId;
        if (!memberId) return;

        // 1) 암송 / 참빛 토글 (방식 A + 결석 후 수동 수정 허용)
        const actBtn = e.target.closest('.act-btn');
        if (actBtn) {
            const field = actBtn.dataset.activity; // 'memorization' | 'chamvit'
            if (field !== 'memorization' && field !== 'chamvit') return;
            const cur = state.logsMap[memberId];
            const nextVal = !(cur && cur[field]);
            const patch = { [field]: nextVal };

            // 아직 출석 상태가 미체크인 학생의 암송/참빛을 켜면 자동으로 출석(또는 자동지각) 전환
            // 이미 '결석'인 학생은 결석 상태를 유지한 채 암송/참빛만 수동 수정 허용
            if (!cur || !cur.attendance_status) {
                patch.attendance_status = (state.autoLate && isAfterLateTime(state.lateTime)) ? '지각' : '출석';
            }
            setMemberLog(memberId, patch);
            renderCheckView();
            return;
        }

        // 2) 출석 / 지각 / 결석 3상태 버튼
        const stBtn = e.target.closest('.st-btn');
        if (stBtn) {
            const targetStatus = stBtn.dataset.status;
            const cur = state.logsMap[memberId];
            const curStatus = cur?.attendance_status || '';

            if (targetStatus === '출석' && state.autoLate && isAfterLateTime(state.lateTime)) {
                const resolved = curStatus === '지각' ? '출석' : '지각';
                setMemberLog(memberId, { attendance_status: resolved });
                if (resolved === '지각' && callbacks.onToast) {
                    callbacks.onToast(`기준 시각(${state.lateTime}) 이후라 지각 처리됨 (다시 누르면 정시 전환)`);
                }
                renderCheckView();
                return;
            }

            if (targetStatus === '결석') {
                // 방식 A: 결석으로 처음 전환할 때 암송·참빛 자동 X 초기화 (이후 수동으로 O 재수정 가능)
                if (curStatus !== '결석') {
                    setMemberLog(memberId, {
                        attendance_status: '결석',
                        memorization: false,
                        chamvit: false
                    });
                }
                renderCheckView();
                openReasonModal(memberId);
                return;
            }

            setMemberLog(memberId, { attendance_status: targetStatus });
            renderCheckView();
            return;
        }

        // 3) 결석 사유 · 특이사항 메모 바
        const reasonBtn = e.target.closest('.reason-bar-btn');
        if (reasonBtn) {
            openReasonModal(memberId);
        }
    });

    // 저장 / 최종 마감 버튼
    document.getElementById('btnSaveAttendance')?.addEventListener('click', () => {
        if (isViewer()) return;
        if (callbacks.onSync) callbacks.onSync();
    });

    document.getElementById('btnFinalizeSession')?.addEventListener('click', () => {
        if (!isMaster()) return;
        if (callbacks.onOpenFinalizeModal) callbacks.onOpenFinalizeModal();
    });

    // 사유 · 메모 모달 이벤트
    document.getElementById('btnCloseReasonModal')?.addEventListener('click', closeReasonModal);
    document.getElementById('reasonModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'reasonModal') closeReasonModal();
    });

    document.getElementById('reasonChipGrid')?.addEventListener('click', (e) => {
        const chip = e.target.closest('.reason-chip');
        if (!chip) return;
        const rid = chip.dataset.reasonId || '';
        selectedReasonId = selectedReasonId === rid ? '' : rid;
        document.querySelectorAll('#reasonChipGrid .reason-chip').forEach((c) => {
            c.classList.toggle('selected', c.dataset.reasonId === selectedReasonId);
        });
    });

    document.getElementById('btnClearReason')?.addEventListener('click', () => {
        if (!modalMemberId) return;
        setMemberLog(modalMemberId, {
            reason_id: '',
            reason_label: '',
            reason_detail: ''
        });
        closeReasonModal();
        renderCheckView();
    });

    document.getElementById('btnApplyReason')?.addEventListener('click', () => {
        if (!modalMemberId) return;
        const reasonObj = selectedReasonId ? getReasonById(selectedReasonId) : null;
        const detail = (document.getElementById('reasonDetailInput')?.value || '').trim();
        const cur = state.logsMap[modalMemberId];
        const curStatus = cur?.attendance_status || '';

        const patch = {
            reason_id: reasonObj ? reasonObj.reason_id : '',
            reason_label: reasonObj ? reasonObj.label : '',
            reason_detail: detail
        };

        // 결석 사유 칩을 직접 고른 경우(지각 제외) 결석으로 전환 + 암송/참빛 초기 X
        if (reasonObj && curStatus !== '결석' && curStatus !== '지각') {
            patch.attendance_status = '결석';
            patch.memorization = false;
            patch.chamvit = false;
        } else if (!curStatus && detail) {
            patch.attendance_status = '결석';
            patch.memorization = false;
            patch.chamvit = false;
        } else if (curStatus) {
            patch.attendance_status = curStatus;
        }

        setMemberLog(modalMemberId, patch);
        closeReasonModal();
        renderCheckView();
    });
}

/* ============================================================================
 * 렌더링 파이프라인
 * ========================================================================== */
export function renderCheckView() {
    if (isViewer()) return;

    // 마스터 범위 토글 UI 동기화
    document.querySelectorAll('#masterScopeGroup .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.scope === state.masterScope);
    });

    // 마스터 전체 보기일 때만 부서/분반 툴바 표시
    const classFilterWrap = document.getElementById('checkClassFilterWrap');
    if (classFilterWrap) {
        classFilterWrap.classList.toggle('hidden', !(isMaster() && state.masterScope === 'all'));
    }

    document.querySelectorAll('#checkDivisionFilter .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.division === state.checkDivision);
    });

    renderCheckClassDropdown();

    document.querySelectorAll('#sortOrderGroup .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.sort === state.sortMode);
    });

    const saveBtn = document.getElementById('btnSaveAttendance');
    if (saveBtn) {
        saveBtn.textContent = (isMaster() && state.masterScope === 'all') ? '변경분 저장' : '우리 반 저장';
    }

    renderSessionBar();
    renderMasterClassProgress();
    renderProgressBanner();
    renderLiveStats();
    renderMemberCards();
    renderDirtyBadge();
}

function renderCheckClassDropdown() {
    const sel = document.getElementById('checkClassSelect');
    if (!sel) return;
    const filteredClasses = (state.classes || []).filter(
        (c) => state.checkDivision === '전체' || c.division === state.checkDivision
    );
    const options = ['<option value="전체">전체 분반</option>'];
    filteredClasses.forEach((c) => {
        const teacherTxt = c.teacher_name ? ` (${c.teacher_name})` : '';
        options.push(
            `<option value="${esc(c.class_id)}" ${state.checkClassId === c.class_id ? 'selected' : ''}>${esc(c.name + teacherTxt)}</option>`
        );
    });
    sel.innerHTML = options.join('');
}

function renderSessionBar() {
    const dateEl = document.getElementById('sessionDate');
    const dayBadgeEl = document.getElementById('sessionDayBadge');
    const typeEl = document.getElementById('sessionType');
    const rateEl = document.getElementById('sessionCountInRate');
    const noteEl = document.getElementById('sessionNote');
    const autoLateEl = document.getElementById('autoLateToggle');
    const lateTimeEl = document.getElementById('lateTimeInput');

    if (dateEl) dateEl.value = state.date;
    if (dayBadgeEl) dayBadgeEl.textContent = `${getDayOfWeekKo(state.date)}요일`;
    if (typeEl) typeEl.value = state.session.session_type || '정규';
    if (rateEl) rateEl.checked = Boolean(state.session.count_in_rate);
    if (noteEl) noteEl.value = state.session.event_note || '';
    if (autoLateEl) autoLateEl.checked = state.autoLate;
    if (lateTimeEl) lateTimeEl.value = state.lateTime;

    const drawer = document.getElementById('sessionDetailDrawer');
    const toggleBtn = document.getElementById('btnToggleSessionPanel');
    if (drawer) drawer.classList.toggle('hidden', !isMaster() || !state.sessionPanelOpen);
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(state.sessionPanelOpen));
        toggleBtn.textContent = state.sessionPanelOpen ? '일정 설정 ▴' : '일정 설정 ▾';
    }

    const metaEl = document.getElementById('sessionSummaryMeta');
    if (!metaEl) return;

    const pills = [];
    const sType = state.session.session_type || '정규';
    pills.push(`<span class="tag ${sType === '정규' ? 'tag-ok' : 'tag-sub'}">${esc(sType)}</span>`);
    pills.push(`<span class="tag">${state.session.count_in_rate ? '시상 분모 반영' : '분모 제외'}</span>`);
    pills.push(`<span class="tag">${state.autoLate ? `자동지각 ${esc(state.lateTime)}` : `기준 ${esc(state.lateTime)} · 수동`}</span>`);
    if (state.session.event_note) {
        pills.push(`<span class="tag tag-cls-mb">${esc(state.session.event_note)}</span>`);
    }
    metaEl.innerHTML = pills.join('');
}

/* ============================================================================
 * 실시간 8개 반 현황 집계 (로컬 미저장 수정 즉시 반영)
 * ========================================================================== */
export function getLiveClassProgress() {
    const statsMap = {};
    (state.classes || []).forEach((c) => {
        statsMap[c.class_id] = {
            ...c,
            active_total: 0,
            checked_cnt: 0,
            site_attended_cnt: 0,
            memorization_cnt: 0,
            chamvit_cnt: 0,
            status: 'pending'
        };
    });

    state.members.forEach((m) => {
        if (!m.active || m.group_status !== '활동') return;
        const box = statsMap[m.class_id];
        if (!box) return;
        box.active_total++;

        const log = state.logsMap[m.member_id];
        if (!log || !log.attendance_status) return;
        box.checked_cnt++;
        if (log.attendance_status === '출석' || log.attendance_status === '지각') {
            box.site_attended_cnt++;
        }
        if (log.memorization) box.memorization_cnt++;
        if (log.chamvit) box.chamvit_cnt++;
    });

    const list = (state.classes || []).map((c) => {
        const box = statsMap[c.class_id];
        if (box.active_total > 0 && box.checked_cnt >= box.active_total) {
            box.status = 'complete';
        } else if (box.checked_cnt > 0) {
            box.status = 'partial';
        } else {
            box.status = 'pending';
        }
        return box;
    });

    const completed = list.filter((x) => x.status === 'complete');
    const pending = list.filter((x) => x.checked_cnt === 0);
    const incomplete = list.filter((x) => x.checked_cnt < x.active_total);

    return {
        total_classes: list.length,
        completed_classes_cnt: completed.length,
        pending_class_names: pending.map((x) => `${x.name}(${x.teacher_name || '미지정'})`),
        incomplete_class_names: incomplete.map((x) => `${x.name}(${x.checked_cnt}/${x.active_total})`),
        classes: list
    };
}

function renderMasterClassProgress() {
    const card = document.getElementById('masterClassProgressCard');
    if (!card) return;
    if (!isMaster()) {
        card.classList.add('hidden');
        return;
    }
    card.classList.remove('hidden');

    const progress = getLiveClassProgress();
    const badge = document.getElementById('classProgressSummaryBadge');
    if (badge) {
        badge.textContent = `${progress.completed_classes_cnt}/${progress.total_classes}반 완료`;
        badge.className = `badge ${progress.completed_classes_cnt === progress.total_classes ? 'badge-ok' : 'badge-warn'}`;
    }

    const grid = document.getElementById('masterClassProgressGrid');
    if (!grid) return;

    grid.innerHTML = progress.classes.map((c) => {
        const statusCls = c.status === 'complete' ? 'is-complete' : (c.status === 'partial' ? 'is-partial' : 'is-pending');
        const isSelected = (state.masterScope === 'all' && state.checkClassId === c.class_id) ||
            (state.masterScope === 'my' && c.class_id === getMyClassId());
        const statusLabel = c.status === 'complete' ? '완료' : (c.status === 'partial' ? '진행중' : '미입력');
        return `
      <button type="button" class="cls-prog-tile ${statusCls} ${isSelected ? 'is-selected' : ''}" data-class-id="${esc(c.class_id)}">
        <div class="cls-prog-head">
          <span class="cls-prog-name">${esc(c.name)}</span>
          <span class="cls-prog-count">${c.checked_cnt}/${c.active_total}</span>
        </div>
        <div class="cls-prog-sub">
          <span>${esc(c.teacher_name || '-')}</span>
          <span>${statusLabel} · 출석 ${c.site_attended_cnt}</span>
        </div>
      </button>
    `;
    }).join('');
}

/* ============================================================================
 * 현재 범위 학생 추출 & 통계 계산
 * ========================================================================== */
function getScopeMembers(includeInactive = false) {
    const myCid = getMyClassId();
    return state.members.filter((m) => {
        // 1) 권한·범위 격리
        if (!isMaster()) {
            if (m.class_id !== myCid) return false;
        } else if (state.masterScope === 'my') {
            if (myCid && m.class_id !== myCid) return false;
        } else {
            if (state.checkDivision !== '전체' && m.division !== state.checkDivision) return false;
            if (state.checkClassId !== '전체' && m.class_id !== state.checkClassId) return false;
        }

        if (includeInactive) return true;
        const log = state.logsMap[m.member_id];
        return (m.active && m.group_status === '활동') || Boolean(log && log.attendance_status);
    });
}

function computeRegularStatsFor(memberList) {
    const regulars = memberList.filter((m) => m.active && m.group_status === '활동');
    const stats = {
        total: regulars.length,
        checked: 0,
        onTime: 0,
        late: 0,
        absent: 0,
        mem: 0,
        chamvit: 0,
        unmarked: 0
    };

    regulars.forEach((m) => {
        const log = state.logsMap[m.member_id];
        if (!log || !log.attendance_status) {
            stats.unmarked++;
            return;
        }
        stats.checked++;
        if (log.attendance_status === '출석') stats.onTime++;
        else if (log.attendance_status === '지각') stats.late++;
        else if (log.attendance_status === '결석') stats.absent++;
        if (log.memorization) stats.mem++;
        if (log.chamvit) stats.chamvit++;
    });

    return stats;
}

export function getScopedRegularStats() {
    return computeRegularStatsFor(getScopeMembers(true));
}

export function getAllRegularStats() {
    return computeRegularStatsFor(state.members);
}

function renderProgressBanner() {
    const stats = getScopedRegularStats();
    const divTag = document.getElementById('checkScopeDivisionTag');
    const titleEl = document.getElementById('checkScopeTitle');
    const textEl = document.getElementById('checkProgressText');
    const fillEl = document.getElementById('checkProgressFill');

    const pct = stats.total > 0 ? Math.round((stats.checked / stats.total) * 100) : 0;
    if (textEl) textEl.textContent = `${stats.checked} / ${stats.total}명 체크 (${pct}%)`;
    if (fillEl) fillEl.style.width = `${pct}%`;

    const myInfo = getEffectiveClassInfo(getMyClassId());
    if (!isMaster() || state.masterScope === 'my') {
        if (divTag) {
            divTag.textContent = myInfo ? myInfo.division : '담당 분반';
            divTag.className = `tag ${myInfo ? getDivisionTagClass(myInfo.division) : ''}`;
        }
        if (titleEl) {
            const tName = state.authUser?.name ? ` · ${state.authUser.name} 선생님` : '';
            titleEl.textContent = `${myInfo ? myInfo.name : '우리 반'}${tName}`;
        }
        return;
    }

    // 마스터 전체 보기 상태
    if (state.checkClassId !== '전체') {
        const info = getEffectiveClassInfo(state.checkClassId);
        if (divTag) {
            divTag.textContent = info ? info.division : '분반';
            divTag.className = `tag ${info ? getDivisionTagClass(info.division) : ''}`;
        }
        if (titleEl) {
            titleEl.textContent = info
                ? `${info.name}${info.teacher_name ? ` (${info.teacher_name} 선생님)` : ''}`
                : state.checkClassId;
        }
    } else {
        if (divTag) {
            divTag.textContent = state.checkDivision === '전체' ? '전체 8반' : state.checkDivision;
            divTag.className = `tag ${state.checkDivision === '고등반' ? 'tag-div-high' : (state.checkDivision === '중등반' ? 'tag-div-middle' : 'tag-ok')}`;
        }
        if (titleEl) {
            titleEl.textContent = state.checkDivision === '전체'
                ? '중고등부 전체 분반 관리 모드'
                : `${state.checkDivision} 전체 분반`;
        }
    }
}

function renderLiveStats() {
    const stats = getScopedRegularStats();
    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setTxt('cntOnTime', stats.onTime);
    setTxt('cntLate', stats.late);
    setTxt('cntAbsent', stats.absent);
    setTxt('cntMem', stats.mem);
    setTxt('cntChamvit', stats.chamvit);
    setTxt('cntUnmarked', stats.unmarked);

    document.querySelectorAll('#liveStatsStrip .stat-pill').forEach((pill) => {
        pill.classList.toggle('active-filter', pill.dataset.statusFilter === state.filterStatus);
    });

    const bar = document.getElementById('activeFilterBar');
    if (!bar) return;
    if (state.filterStatus !== '전체') {
        const labelMap = {
            출석: '정시 출석 학생만 보는 중',
            지각: '지각 학생만 보는 중',
            결석: '결석 학생만 보는 중',
            암송: '말씀 암송 완료 학생만 보는 중',
            참빛: '참빛 완료 학생만 보는 중',
            미체크: '아직 체크하지 않은 학생만 보는 중'
        };
        setTxt('activeFilterLabel', labelMap[state.filterStatus] || '');
        bar.classList.remove('hidden');
    } else {
        bar.classList.add('hidden');
    }
}

/* ============================================================================
 * 3상태 + 2토글 학생 카드 렌더링
 * ========================================================================== */
function renderCardHtml(m) {
    const log = state.logsMap[m.member_id] || {};
    const st = log.attendance_status || '';
    const isDirty = state.dirtyIds.has(m.member_id);
    const isPresent = st === '출석' || st === '지각';
    const isAllClear = isPresent && Boolean(log.memorization) && Boolean(log.chamvit);

    const classInfo = getEffectiveClassInfo(m.class_id);
    const reasonObj = log.reason_id ? getReasonById(log.reason_id) : null;
    const reasonText = [log.reason_label, log.reason_detail].filter(Boolean).join(' · ');

    const statuses = ['출석', '지각', '결석'];
    const statusBtnsHtml = statuses.map((s) => `
    <button type="button" class="st-btn ${st === s ? `active-${s}` : ''}" data-status="${s}">${s}</button>
  `).join('');

    return `
    <article class="member-card ${st ? `status-${st}` : ''} ${isAllClear ? 'is-all-clear' : ''} ${isDirty ? 'is-dirty' : ''}" data-member-id="${esc(m.member_id)}">
      <div class="member-head">
        <div class="member-meta">
          <span class="member-name">${esc(m.name)}</span>
          ${m.grade ? `<span class="tag">${esc(m.grade)}</span>` : ''}
          <span class="tag ${getClassTagClass(m.class_id)}">${esc(classInfo ? classInfo.name : m.class_id)}</span>
          ${m.group_status !== '활동' ? `<span class="tag tag-sub">${esc(m.group_status)}</span>` : ''}
          ${!m.active ? '<span class="tag">비활성</span>' : ''}
        </div>
        ${isAllClear ? '<span class="badge-allclear">★ 3/3 달성</span>' : ''}
      </div>

      <div class="status-btn-row">${statusBtnsHtml}</div>

      <div class="activity-btn-row">
        <button type="button" class="act-btn btn-mem ${log.memorization ? 'active' : ''}" data-activity="memorization">
          <span>말씀 암송</span>
          <span class="act-pill">${log.memorization ? 'O' : 'X'}</span>
        </button>
        <button type="button" class="act-btn btn-chamvit ${log.chamvit ? 'active' : ''}" data-activity="chamvit">
          <span>참빛</span>
          <span class="act-pill">${log.chamvit ? 'O' : 'X'}</span>
        </button>
      </div>

      <button type="button" class="reason-bar-btn ${reasonText ? 'has-reason' : ''}">
        <span class="reason-bar-left">
          ${reasonText
            ? `<span class="reason-dot" style="background:${esc(reasonObj?.color_hex || '#64748b')}"></span><span>${esc(reasonText)}</span>`
            : '<span>+ 결석 사유 · 특이사항 메모 입력</span>'}
        </span>
        <span class="reason-bar-edit">${reasonText ? '수정' : '선택'}</span>
      </button>
    </article>
  `;
}

function renderMemberCards() {
    const container = document.getElementById('memberCardList');
    if (!container) return;

    const baseList = getScopeMembers(state.showInactive);
    const filtered = baseList.filter((m) => {
        const log = state.logsMap[m.member_id] || {};
        if (!matchesKoreanQuery(m.name, state.searchQuery)) return false;

        if (state.filterStatus !== '전체') {
            if (state.filterStatus === '미체크' && log.attendance_status) return false;
            if (state.filterStatus === '암송' && !log.memorization) return false;
            if (state.filterStatus === '참빛' && !log.chamvit) return false;
            if (['출석', '지각', '결석'].includes(state.filterStatus) && log.attendance_status !== state.filterStatus) {
                return false;
            }
        }
        return true;
    });

    if (filtered.length === 0) {
        container.innerHTML = '<div class="card muted">조건에 맞는 학생이 없습니다. 상단 필터나 검색어를 확인해 주세요.</div>';
        return;
    }

    // 마스터 전체 보기(개별 분반 미선택)일 때는 8개 분반별 섹션으로 구분 표시
    const groupByClass = isMaster() && state.masterScope === 'all' && state.checkClassId === '전체';
    if (groupByClass) {
        const blocks = [];
        (state.classes || []).forEach((cls) => {
            const inClass = sortMembers(filtered.filter((m) => m.class_id === cls.class_id), state.sortMode);
            if (inClass.length === 0) return;
            const divCls = cls.division === '고등반' ? 'is-high' : 'is-middle';
            const teacherTxt = cls.teacher_name ? ` · ${cls.teacher_name} 선생님` : '';
            blocks.push(`
        <div>
          <h3 class="group-section-title ${divCls}">
            <span class="tag ${getDivisionTagClass(cls.division)}">${esc(cls.division)}</span>
            <span>${esc(cls.name)}${esc(teacherTxt)} (${inClass.length}명)</span>
          </h3>
          <div class="member-grid">${inClass.map(renderCardHtml).join('')}</div>
        </div>
      `);
        });
        container.innerHTML = blocks.join('');
        return;
    }

    const sorted = sortMembers(filtered, state.sortMode);
    container.innerHTML = `<div class="member-grid">${sorted.map(renderCardHtml).join('')}</div>`;
}

function renderDirtyBadge() {
    const badge = document.getElementById('dirtyBadge');
    if (!badge) return;
    const count = state.dirtyIds.size;
    if (count > 0) {
        badge.textContent = `미저장 ${count}명`;
        badge.className = 'badge badge-warn';
    } else if (state.session.finalized_at) {
        badge.textContent = `최종 마감됨 (${state.session.finalized_at.slice(11, 16)})`;
        badge.className = 'badge badge-ok';
    } else {
        badge.textContent = '동기화됨';
        badge.className = 'badge badge-muted';
    }
}

/* ============================================================================
 * 결석 사유 · 특이사항 메모 모달
 * ========================================================================== */
function openReasonModal(memberId) {
    modalMemberId = memberId;
    const member = state.members.find((m) => m.member_id === memberId);
    const log = state.logsMap[memberId] || {};
    selectedReasonId = log.reason_id || '';

    const titleEl = document.getElementById('reasonModalTitle');
    const detailEl = document.getElementById('reasonDetailInput');
    const chipGrid = document.getElementById('reasonChipGrid');

    if (titleEl) titleEl.textContent = `${member ? member.name : ''} 결석 사유 · 메모`;
    if (detailEl) detailEl.value = log.reason_detail || '';
    if (chipGrid) {
        chipGrid.innerHTML = getActiveReasons().map((r) => `
      <button
        type="button"
        class="reason-chip ${r.reason_id === selectedReasonId ? 'selected' : ''}"
        data-reason-id="${esc(r.reason_id)}"
      >
        <span class="reason-dot" style="background:${esc(r.color_hex)}"></span>
        <span>${esc(r.label)}</span>
      </button>
    `).join('');
    }

    const modal = document.getElementById('reasonModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeReasonModal() {
    modalMemberId = null;
    const modal = document.getElementById('reasonModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}