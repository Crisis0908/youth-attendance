/**
 * 2027 중고등부 출석부 TAB 3: 마스터 관리(학생·사유·교사코드) & 새친구 모달 (v1.0.0)
 */
import {
    CONFIG,
    esc,
    getClassTagClass,
    matchesKoreanQuery,
    sortMembers
} from './config.js?v=1.0.0';
import {
    apiAddGuest,
    apiUpsertMember,
    apiUpsertReason,
    apiUpsertTeacher
} from './api.js?v=1.0.0';
import {
    getEffectiveClassInfo,
    getMyClassId,
    isMaster,
    isViewer,
    state
} from './state.js?v=1.0.0';

let callbacks = {};

export function initAdminView(handlers) {
    callbacks = handlers || {};

    // 관리 서브 탭 전환
    document.getElementById('adminSubTabBar')?.addEventListener('click', (e) => {
        if (!isMaster()) return;
        const btn = e.target.closest('.subtab-btn');
        if (!btn) return;
        state.adminSubTab = btn.dataset.subtab || 'members';
        renderAdminView();
    });

    // 학생 명단 필터 · 분반 · 검색
    document.getElementById('adminMemberFilter')?.addEventListener('click', (e) => {
        if (!isMaster()) return;
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.adminMemberFilter = btn.dataset.filter || '전체';
        if (state.adminMemberFilter !== '중등반' && state.adminMemberFilter !== '고등반') {
            state.adminClassFilter = '전체';
        }
        renderAdminView();
    });

    document.getElementById('adminClassFilter')?.addEventListener('change', (e) => {
        if (!isMaster()) return;
        state.adminClassFilter = e.target.value || '전체';
        renderAdminMembersTable();
    });

    document.getElementById('adminMemberSearch')?.addEventListener('input', (e) => {
        if (!isMaster()) return;
        state.adminMemberSearch = e.target.value;
        renderAdminMembersTable();
    });

    // 학생 모달 (관리자 추가/수정 + 분반 교사 새친구 공용)
    document.getElementById('btnNewMember')?.addEventListener('click', () => {
        if (!isMaster()) return;
        openMemberModal(null, false);
    });
    document.getElementById('btnCloseMemberModal')?.addEventListener('click', closeMemberModal);
    document.getElementById('btnCancelMember')?.addEventListener('click', closeMemberModal);
    document.getElementById('memberModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'memberModal') closeMemberModal();
    });

    document.getElementById('adminMembersBody')?.addEventListener('click', async (e) => {
        if (!isMaster()) return;

        const promoteBtn = e.target.closest('.btn-promote-guest');
        if (promoteBtn) {
            const m = state.members.find((x) => x.member_id === promoteBtn.dataset.id);
            if (!m) return;
            await saveMemberPayload({ ...m, group_status: '활동', active: true }, `${m.name} 학생이 정식 학생(활동)으로 전환되었습니다.`);
            return;
        }

        const editBtn = e.target.closest('.btn-edit-member');
        if (editBtn) {
            const m = state.members.find((x) => x.member_id === editBtn.dataset.id);
            if (m) openMemberModal(m, false);
            return;
        }

        const toggleBtn = e.target.closest('.btn-toggle-member');
        if (toggleBtn) {
            const m = state.members.find((x) => x.member_id === toggleBtn.dataset.id);
            if (!m) return;
            await saveMemberPayload({ ...m, active: !m.active });
        }
    });

    document.getElementById('memberForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isViewer()) return;

        const mode = document.getElementById('mfMode')?.value || 'admin';
        const name = (document.getElementById('mfName')?.value || '').trim();
        const grade = (document.getElementById('mfGrade')?.value || '').trim();
        const classId = document.getElementById('mfClassId')?.value || getMyClassId();

        // 새친구 추가 모드 (분반 교사 허용)
        if (mode === 'guest') {
            const ok = await saveGuestPayload({
                name,
                grade,
                class_id: isMaster() ? classId : getMyClassId(),
                joined_at: state.date
            });
            if (ok) closeMemberModal();
            return;
        }

        // 마스터 전용 학생 등록/수정
        if (!isMaster()) return;
        const payload = {
            member_id: (document.getElementById('mfMemberId')?.value || '').trim(),
            name,
            grade,
            class_id: classId,
            group_status: document.getElementById('mfGroupStatus')?.value || '활동',
            joined_at: document.getElementById('mfJoinedAt')?.value || CONFIG.REGIME_START_DATE,
            sort_order: (document.getElementById('mfSortOrder')?.value || '').trim(),
            active: document.getElementById('mfActive')?.checked ?? true
        };
        const ok = await saveMemberPayload(payload);
        if (ok) closeMemberModal();
    });

    // 결석 사유 모달
    document.getElementById('btnNewReason')?.addEventListener('click', () => {
        if (!isMaster()) return;
        openEditReasonModal(null);
    });
    document.getElementById('btnCloseEditReasonModal')?.addEventListener('click', closeEditReasonModal);
    document.getElementById('btnCancelEditReason')?.addEventListener('click', closeEditReasonModal);
    document.getElementById('editReasonModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'editReasonModal') closeEditReasonModal();
    });

    document.getElementById('adminReasonsBody')?.addEventListener('click', async (e) => {
        if (!isMaster()) return;
        const editBtn = e.target.closest('.btn-edit-reason');
        if (editBtn) {
            const r = state.reasons.find((x) => x.reason_id === editBtn.dataset.id);
            if (r) openEditReasonModal(r);
            return;
        }
        const toggleBtn = e.target.closest('.btn-toggle-reason');
        if (toggleBtn) {
            const r = state.reasons.find((x) => x.reason_id === toggleBtn.dataset.id);
            if (!r) return;
            await saveReasonPayload({ ...r, active: !r.active });
        }
    });

    document.getElementById('editReasonForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!isMaster()) return;
        const payload = {
            reason_id: (document.getElementById('rfReasonId')?.value || '').trim(),
            label: (document.getElementById('rfLabel')?.value || '').trim(),
            color_hex: document.getElementById('rfColorHex')?.value || '#64748B',
            sort_order: (document.getElementById('rfSortOrder')?.value || '').trim(),
            active: document.getElementById('rfActive')?.checked ?? true
        };
        const ok = await saveReasonPayload(payload);
        if (ok) closeEditReasonModal();
    });

    // 교사 · 고유 코드 모달
    document.getElementById('btnNewTeacher')?.addEventListener('click', () => {
        if (!isMaster()) return;
        openEditTeacherModal(null);
    });
    document.getElementById('btnCloseEditTeacherModal')?.addEventListener('click', closeEditTeacherModal);
    document.getElementById('btnCancelEditTeacher')?.addEventListener('click', closeEditTeacherModal);
    document.getElementById('editTeacherModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'editTeacherModal') closeEditTeacherModal();
    });

    document.getElementById('tfRole')?.addEventListener('change', (e) => {
        toggleTeacherClassField(e.target.value);
    });

    document.getElementById('adminTeachersBody')?.addEventListener('click', async (e) => {
        if (!isMaster()) return;

        const copyBtn = e.target.closest('.btn-copy-code');
        if (copyBtn) {
            const code = copyBtn.dataset.code || '';
            const name = copyBtn.dataset.name || '';
            await copySimpleText(code, `${name} 고유 코드(${code})가 복사되었습니다.`);
            return;
        }

        const editBtn = e.target.closest('.btn-edit-teacher');
        if (editBtn) {
            const t = state.teachers.find((x) => x.teacher_id === editBtn.dataset.id);
            if (t) openEditTeacherModal(t);
            return;
        }

        const toggleBtn = e.target.closest('.btn-toggle-teacher');
        if (toggleBtn) {
            const t = state.teachers.find((x) => x.teacher_id === toggleBtn.dataset.id);
            if (!t) return;
            await saveTeacherPayload({ ...t, active: !t.active });
        }
    });

    document.getElementById('editTeacherForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!isMaster()) return;
        const role = document.getElementById('tfRole')?.value || 'CLASS_TEACHER';
        const payload = {
            teacher_id: (document.getElementById('tfTeacherId')?.value || '').trim(),
            name: (document.getElementById('tfName')?.value || '').trim(),
            title: (document.getElementById('tfTitle')?.value || '').trim(),
            role,
            assigned_class_id: role === 'VIEWER' ? '' : (document.getElementById('tfAssignedClassId')?.value || ''),
            access_code: (document.getElementById('tfAccessCode')?.value || '').trim(),
            active: document.getElementById('tfActive')?.checked ?? true
        };
        const ok = await saveTeacherPayload(payload);
        if (ok) closeEditTeacherModal();
    });
}

/* ============================================================================
 * 분반 교사 · 마스터 공용 새친구 즉석 추가 진입점
 * ========================================================================== */
export function openGuestModal() {
    if (isViewer()) return;
    openMemberModal(null, true);
}

/* ============================================================================
 * 마스터 관리 탭 렌더링
 * ========================================================================== */
export function renderAdminView() {
    if (!isMaster()) return;

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };
    setTxt('adminMemberCountBadge', state.members.length);
    setTxt('adminReasonCountBadge', state.reasons.length);
    setTxt('adminTeacherCountBadge', state.teachers.length);

    document.querySelectorAll('#adminSubTabBar .subtab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.subtab === state.adminSubTab);
    });

    document.getElementById('adminPanelMembers')?.classList.toggle('hidden', state.adminSubTab !== 'members');
    document.getElementById('adminPanelReasons')?.classList.toggle('hidden', state.adminSubTab !== 'reasons');
    document.getElementById('adminPanelTeachers')?.classList.toggle('hidden', state.adminSubTab !== 'teachers');

    document.querySelectorAll('#adminMemberFilter .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.filter === state.adminMemberFilter);
    });

    renderAdminClassFilter();
    renderAdminMembersTable();
    renderAdminReasonsTable();
    renderAdminTeachersTable();
}

function renderAdminClassFilter() {
    const sel = document.getElementById('adminClassFilter');
    if (!sel) return;
    const f = state.adminMemberFilter;
    const classes = (state.classes || []).filter((c) => {
        if (f === '중등반') return c.division === '중등반';
        if (f === '고등반') return c.division === '고등반';
        return true;
    });
    const opts = ['<option value="전체">전체 분반</option>'];
    classes.forEach((c) => {
        opts.push(`<option value="${esc(c.class_id)}" ${state.adminClassFilter === c.class_id ? 'selected' : ''}>${esc(c.name)}</option>`);
    });
    sel.innerHTML = opts.join('');
}

function renderAdminMembersTable() {
    const tbody = document.getElementById('adminMembersBody');
    if (!tbody) return;

    const filtered = state.members.filter((m) => {
        if (state.adminMemberFilter === '중등반' && m.division !== '중등반') return false;
        if (state.adminMemberFilter === '고등반' && m.division !== '고등반') return false;
        if (state.adminMemberFilter === '게스트' && m.group_status !== '게스트') return false;
        if (state.adminMemberFilter === '비활성' && m.active) return false;
        if (state.adminClassFilter !== '전체' && m.class_id !== state.adminClassFilter) return false;
        if (!matchesKoreanQuery(m.name, state.adminMemberSearch)) return false;
        return true;
    });

    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="muted">표시할 학생 명단이 없습니다.</td></tr>';
        return;
    }

    const sorted = sortMembers(filtered, 'order_asc');
    tbody.innerHTML = sorted.map((m) => {
        const cInfo = getEffectiveClassInfo(m.class_id);
        const isGuest = m.group_status === '게스트';
        return `
      <tr class="${m.active ? '' : 'row-inactive'}">
        <td data-label="ID">${esc(m.member_id)}</td>
        <td data-label="이름"><strong>${esc(m.name)}</strong></td>
        <td data-label="분반"><span class="tag ${getClassTagClass(m.class_id)}">${esc(cInfo ? cInfo.name : m.class_id)}</span></td>
        <td data-label="학년">${esc(m.grade || '-')}</td>
        <td data-label="상태"><span class="tag ${m.group_status === '활동' ? 'tag-ok' : 'tag-sub'}">${esc(m.group_status)}</span></td>
        <td data-label="등록일">${esc(m.joined_at || '-')}</td>
        <td data-label="활성"><span class="tag ${m.active ? 'tag-ok' : ''}">${m.active ? '활성' : '비활성'}</span></td>
        <td data-label="관리">
          <div class="action-cell">
            ${isGuest ? `<button type="button" class="btn btn-accent btn-sm btn-promote-guest" data-id="${esc(m.member_id)}">정식 전환</button>` : ''}
            <button type="button" class="btn btn-outline btn-sm btn-edit-member" data-id="${esc(m.member_id)}">수정</button>
            <button type="button" class="btn btn-outline btn-sm btn-toggle-member" data-id="${esc(m.member_id)}">${m.active ? '숨김' : '복원'}</button>
          </div>
        </td>
      </tr>
    `;
    }).join('');
}

function renderAdminReasonsTable() {
    const tbody = document.getElementById('adminReasonsBody');
    if (!tbody) return;

    if (state.reasons.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="muted">등록된 결석 사유가 없습니다.</td></tr>';
        return;
    }

    tbody.innerHTML = state.reasons.map((r) => `
    <tr class="${r.active ? '' : 'row-inactive'}">
      <td data-label="ID">${esc(r.reason_id)}</td>
      <td data-label="사유명"><strong>${esc(r.label)}</strong></td>
      <td data-label="색상">
        <span class="swatch">
          <span class="swatch-box" style="background:${esc(r.color_hex)}"></span>
          <span>${esc(r.color_hex)}</span>
        </span>
      </td>
      <td data-label="순서">${esc(r.sort_order)}</td>
      <td data-label="활성"><span class="tag ${r.active ? 'tag-ok' : ''}">${r.active ? '활성' : '비활성'}</span></td>
      <td data-label="관리">
        <div class="action-cell">
          <button type="button" class="btn btn-outline btn-sm btn-edit-reason" data-id="${esc(r.reason_id)}">수정</button>
          <button type="button" class="btn btn-outline btn-sm btn-toggle-reason" data-id="${esc(r.reason_id)}">${r.active ? '숨김' : '복원'}</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function getRoleBadgeHtml(role) {
    if (role === 'MASTER_ADMIN') return '<span class="badge badge-master">마스터</span>';
    if (role === 'VIEWER') return '<span class="badge badge-viewer">열람전용</span>';
    return '<span class="badge badge-ok">분반교사</span>';
}

function renderAdminTeachersTable() {
    const tbody = document.getElementById('adminTeachersBody');
    if (!tbody) return;

    if (state.teachers.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="muted">등록된 교사 계정이 없습니다.</td></tr>';
        return;
    }

    tbody.innerHTML = state.teachers.map((t) => {
        const cInfo = t.assigned_class_id ? getEffectiveClassInfo(t.assigned_class_id) : null;
        const classBadge = cInfo
            ? `<span class="tag ${getClassTagClass(cInfo.class_id)}">${esc(cInfo.name)}</span>`
            : '<span class="muted">전체 열람</span>';
        return `
      <tr class="${t.active ? '' : 'row-inactive'}">
        <td data-label="ID">${esc(t.teacher_id)}</td>
        <td data-label="이름 · 직책"><strong>${esc(t.name)}</strong> ${t.title ? `<span class="muted">(${esc(t.title)})</span>` : ''}</td>
        <td data-label="권한">${getRoleBadgeHtml(t.role)}</td>
        <td data-label="담당 분반">${classBadge}</td>
        <td data-label="고유 코드"><span class="code-chip">${esc(t.access_code || '')}</span></td>
        <td data-label="활성"><span class="tag ${t.active ? 'tag-ok' : ''}">${t.active ? '활성' : '비활성'}</span></td>
        <td data-label="관리">
          <div class="action-cell">
            <button type="button" class="btn btn-outline btn-sm btn-copy-code" data-code="${esc(t.access_code || '')}" data-name="${esc(t.name)}">복사</button>
            <button type="button" class="btn btn-outline btn-sm btn-edit-teacher" data-id="${esc(t.teacher_id)}">수정</button>
            <button type="button" class="btn btn-outline btn-sm btn-toggle-teacher" data-id="${esc(t.teacher_id)}">${t.active ? '비활성' : '복원'}</button>
          </div>
        </td>
      </tr>
    `;
    }).join('');
}

/* ============================================================================
 * 모달 열기 / 닫기
 * ========================================================================== */
function openMemberModal(member, isGuestQuick) {
    const titleEl = document.getElementById('memberModalTitle');
    const modeEl = document.getElementById('mfMode');
    const classEl = document.getElementById('mfClassId');
    const statusWrap = document.getElementById('mfStatusFieldWrap');
    const extraWrap = document.getElementById('mfAdminExtraWrap');
    const activeWrap = document.getElementById('mfActiveWrap');

    const isGuestMode = Boolean(isGuestQuick);
    if (modeEl) modeEl.value = isGuestMode ? 'guest' : 'admin';

    if (titleEl) {
        titleEl.textContent = member
            ? `학생 정보 수정 (${member.member_id})`
            : (isGuestMode ? '새친구(게스트) 추가' : '신규 학생 추가');
    }

    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
    };

    const defaultClass = member
        ? member.class_id
        : (isMaster() && state.masterScope === 'all' && state.checkClassId !== '전체'
            ? state.checkClassId
            : (getMyClassId() || 'M-B1'));

    setVal('mfMemberId', member ? member.member_id : '');
    setVal('mfName', member ? member.name : '');
    setVal('mfGrade', member ? (member.grade || '') : '');
    setVal('mfClassId', defaultClass);
    setVal('mfGroupStatus', member ? member.group_status : (isGuestMode ? '게스트' : '활동'));
    setVal('mfJoinedAt', member ? (member.joined_at || CONFIG.REGIME_START_DATE) : state.date);
    setVal('mfSortOrder', member ? member.sort_order : '');

    const activeEl = document.getElementById('mfActive');
    if (activeEl) activeEl.checked = member ? Boolean(member.active) : true;

    // 분반 교사의 새친구 추가 시 담당 분반 고정 및 관리 필드 숨김
    if (classEl) classEl.disabled = isGuestMode && !isMaster();
    if (statusWrap) statusWrap.classList.toggle('hidden', isGuestMode);
    if (extraWrap) extraWrap.classList.toggle('hidden', isGuestMode);
    if (activeWrap) activeWrap.classList.toggle('hidden', isGuestMode);

    const modal = document.getElementById('memberModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeMemberModal() {
    const modal = document.getElementById('memberModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

function openEditReasonModal(reason) {
    const titleEl = document.getElementById('editReasonModalTitle');
    if (titleEl) titleEl.textContent = reason ? `결석 사유 수정 (${reason.reason_id})` : '새 결석 사유 추가';

    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
    };
    setVal('rfReasonId', reason ? reason.reason_id : '');
    setVal('rfLabel', reason ? reason.label : '');
    setVal('rfColorHex', reason ? (reason.color_hex || '#64748B') : '#6366F1');
    setVal('rfSortOrder', reason ? reason.sort_order : '');

    const activeEl = document.getElementById('rfActive');
    if (activeEl) activeEl.checked = reason ? Boolean(reason.active) : true;

    const modal = document.getElementById('editReasonModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeEditReasonModal() {
    const modal = document.getElementById('editReasonModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

function toggleTeacherClassField(role) {
    const wrap = document.getElementById('tfClassFieldWrap');
    const sel = document.getElementById('tfAssignedClassId');
    const isViewerRole = role === 'VIEWER';
    if (wrap) wrap.classList.toggle('hidden', isViewerRole);
    if (sel) {
        sel.required = role === 'CLASS_TEACHER';
        if (isViewerRole) sel.value = '';
    }
}

function openEditTeacherModal(teacher) {
    const titleEl = document.getElementById('editTeacherModalTitle');
    if (titleEl) titleEl.textContent = teacher ? `교사 · 코드 수정 (${teacher.teacher_id})` : '새 교사 · 코드 추가';

    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
    };
    const role = teacher ? teacher.role : 'CLASS_TEACHER';
    setVal('tfTeacherId', teacher ? teacher.teacher_id : '');
    setVal('tfName', teacher ? teacher.name : '');
    setVal('tfTitle', teacher ? (teacher.title || '') : '');
    setVal('tfRole', role);
    setVal('tfAssignedClassId', teacher ? (teacher.assigned_class_id || '') : 'M-B1');
    setVal('tfAccessCode', teacher ? (teacher.access_code || '') : '');

    const activeEl = document.getElementById('tfActive');
    if (activeEl) activeEl.checked = teacher ? Boolean(teacher.active) : true;
    toggleTeacherClassField(role);

    const modal = document.getElementById('editTeacherModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeEditTeacherModal() {
    const modal = document.getElementById('editTeacherModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

/* ============================================================================
 * 서버 저장 핸들러
 * ========================================================================== */
async function saveGuestPayload(payload) {
    try {
        if (callbacks.setLoading) callbacks.setLoading(true, '새친구 등록 중...');
        const res = await apiAddGuest(payload);
        state.members = res.members || state.members;
        state.showInactive = true; // 등록 직후 화면에서 바로 체크 가능하도록 표시
        const toggleEl = document.getElementById('showInactiveToggle');
        if (toggleEl) toggleEl.checked = true;
        if (callbacks.onDataChanged) callbacks.onDataChanged();
        if (callbacks.onToast) callbacks.onToast(`${res.member.name} 새친구가 추가되었습니다. 출석을 체크해 주세요.`);
        return true;
    } catch (err) {
        if (callbacks.onToast) callbacks.onToast(err.message);
        return false;
    } finally {
        if (callbacks.setLoading) callbacks.setLoading(false);
    }
}

async function saveMemberPayload(payload, customMsg) {
    try {
        if (callbacks.setLoading) callbacks.setLoading(true, '학생 명단 저장 중...');
        const res = await apiUpsertMember(payload);
        state.members = res.members || state.members;
        if (callbacks.onDataChanged) callbacks.onDataChanged();
        if (callbacks.onToast) callbacks.onToast(customMsg || `${res.member.name} 학생 명단이 저장되었습니다.`);
        return true;
    } catch (err) {
        if (callbacks.onToast) callbacks.onToast(err.message);
        return false;
    } finally {
        if (callbacks.setLoading) callbacks.setLoading(false);
    }
}

async function saveReasonPayload(payload) {
    try {
        if (callbacks.setLoading) callbacks.setLoading(true, '결석 사유 저장 중...');
        const res = await apiUpsertReason(payload);
        state.reasons = res.reasons || state.reasons;
        if (callbacks.onDataChanged) callbacks.onDataChanged();
        if (callbacks.onToast) callbacks.onToast(`'${res.reason.label}' 사유가 저장되었습니다.`);
        return true;
    } catch (err) {
        if (callbacks.onToast) callbacks.onToast(err.message);
        return false;
    } finally {
        if (callbacks.setLoading) callbacks.setLoading(false);
    }
}

async function saveTeacherPayload(payload) {
    try {
        if (callbacks.setLoading) callbacks.setLoading(true, '교사 · 코드 저장 중...');
        const res = await apiUpsertTeacher(payload);
        state.teachers = res.teachers || state.teachers;
        if (callbacks.onDataChanged) callbacks.onDataChanged();
        if (callbacks.onToast) callbacks.onToast(`${res.teacher.name} 교사 계정이 저장되었습니다.`);
        return true;
    } catch (err) {
        if (callbacks.onToast) callbacks.onToast(err.message);
        return false;
    } finally {
        if (callbacks.setLoading) callbacks.setLoading(false);
    }
}

async function copySimpleText(text, successMsg) {
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        if (callbacks.onToast) callbacks.onToast(successMsg);
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        if (callbacks.onToast) callbacks.onToast(successMsg);
    }
}