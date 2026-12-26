/**
 * 2027 중고등부 출석부 TAB 2: 주간 보고서 · 5탭 추이 · 출결표(B) · 연말 시상 · 개인 타임라인(A) (v1.0.5)
 * - v1.0.5: 30초 무로딩 자동 갱신 및 탭 전환 시 출결표 가로 스크롤 위치 유지
 */
import {
    CONFIG,
    esc,
    getClassTagClass,
    getDayOfWeekKo,
    getDivisionTagClass,
    getQuarter,
    matchesKoreanQuery,
    parseGradeRank,
    todayKstStr
} from './config.js?v=1.0.0';
import {
    DEFAULT_AWARD_CONFIG,
    getEffectiveClassInfo,
    isMaster,
    resetAwardDraftFromSaved,
    state
} from './state.js?v=1.0.0';

const charts = {
    status: null,
    division: null,
    trend: null,
    reason: null
};

let callbacks = {};
let lastPersonalRows = [];
let lastPersonalTotalSessions = 0;
let lastMatrixExport = { dates: [], rows: [], metric: 'attendance', rangeLabel: '' };
let savedMatrixScrollLeft = 0;
let isRestoringMatrixScroll = false;

// 모달(아이디어 A) 내부 상태
let historyModalMemberId = null;
let historyModalFilter = 'all'; // 'all' | 'issues'
let historyModalIncludeBreak = false;
let historyModalFocusDate = '';

function ensureViewState() {
    if (!state.trendTab) state.trendTab = 'all'; // 'all' | 'middle' | 'high' | 'mem' | 'chamvit'
    if (!state.matrixMetric) state.matrixMetric = 'attendance';
    if (!state.matrixRange) state.matrixRange = 'recent_8';
    if (!state.matrixDivision) state.matrixDivision = '전체';
    if (!state.matrixClassId) state.matrixClassId = '전체';
    if (state.matrixSearch === undefined) state.matrixSearch = '';
    if (state.matrixAbsentOnly === undefined) state.matrixAbsentOnly = false;
    if (state.matrixShowInactive === undefined) state.matrixShowInactive = false;
}

function formatTeacherShort(name) {
    const clean = String(name || '').trim();
    if (!clean) return '-';
    if (clean.endsWith('t') || clean.endsWith('T')) return clean;
    return `${clean}t`;
}

function normalizeReportText(rawText) {
    let out = String(rawText || '')
        .replace(/■\s*말씀\s*암송/g, '■ 암송')
        .replace(/현장\s*출석/g, '출석');
    const classes = Array.isArray(state.report?.class_summary)
        ? state.report.class_summary
        : (state.classes || []);
    classes.forEach((c) => {
        const tName = String(c.teacher_name || '').trim();
        if (!tName || tName.endsWith('t') || tName.endsWith('T')) return;
        const escaped = tName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(`\\(${escaped}\\):`, 'g'), `(${tName}t):`);
    });
    return out;
}

/* ============================================================================
 * 공통 로그 인덱스 · 실현 주일 추출 · 연속 결석 계산
 * ========================================================================== */
function buildCompactLogIndex() {
    const byMember = {};
    const loggedSessionIds = new Set();

    (state.allLogsCompact || []).forEach((item) => {
        if (!Array.isArray(item) || !item[0] || !item[1]) return;
        const sid = String(item[0]);
        const mid = String(item[1]);
        const status = String(item[2] || '');
        const mem = item[3] === 1 || item[3] === true;
        const chamvit = item[4] === 1 || item[4] === true;
        const reasonLabel = String(item[5] || '');
        const reasonDetail = String(item[6] || '');

        loggedSessionIds.add(sid);
        if (!byMember[mid]) byMember[mid] = {};
        byMember[mid][sid] = { status, mem, chamvit, reasonLabel, reasonDetail };
    });

    Object.values(state.logsMap || {}).forEach((log) => {
        if (!log || !log.session_id || !log.member_id || !log.attendance_status) return;
        const sid = String(log.session_id);
        const mid = String(log.member_id);
        loggedSessionIds.add(sid);
        if (!byMember[mid]) byMember[mid] = {};
        byMember[mid][sid] = {
            status: String(log.attendance_status || ''),
            mem: Boolean(log.memorization),
            chamvit: Boolean(log.chamvit),
            reasonLabel: String(log.reason_label || ''),
            reasonDetail: String(log.reason_detail || '')
        };
    });

    return { byMember, loggedSessionIds };
}

function getRealizedSessions({ includeNonRegular = false, cutoffDate = null } = {}) {
    const { loggedSessionIds } = buildCompactLogIndex();
    const sesMap = {};
    (state.sessions || []).forEach((s) => {
        if (s && s.session_id) sesMap[s.session_id] = s;
    });

    loggedSessionIds.forEach((sid) => {
        if (!sesMap[sid]) {
            sesMap[sid] = {
                session_id: sid,
                quarter: getQuarter(sid),
                session_type: '정규',
                count_in_rate: true,
                event_note: '',
                finalized_at: ''
            };
        }
    });

    const today = todayKstStr();
    return Object.values(sesMap)
        .filter((s) => {
            const sid = s.session_id;
            if (!sid || sid < CONFIG.REGIME_START_DATE) return false;
            if (cutoffDate && sid > cutoffDate) return false;

            const isRealized = Boolean(s.finalized_at) || loggedSessionIds.has(sid) || (includeNonRegular && !s.count_in_rate && sid <= today);
            if (!isRealized) return false;
            if (!includeNonRegular && !s.count_in_rate) return false;
            return true;
        })
        .sort((a, b) => a.session_id.localeCompare(b.session_id));
}

function computeRecentAbsentStreak(member, regularSessionsAsc, logByMember) {
    const joinedAt = member.joined_at || CONFIG.REGIME_START_DATE;
    const mLogs = logByMember[member.member_id] || {};
    let streak = 0;

    for (let i = regularSessionsAsc.length - 1; i >= 0; i--) {
        const s = regularSessionsAsc[i];
        if (s.session_id < joinedAt) break;
        const log = mLogs[s.session_id];

        if (log && log.status === '결석') {
            streak++;
        } else if (log && (log.status === '출석' || log.status === '지각')) {
            break;
        } else if (s.finalized_at) {
            streak++;
        } else {
            continue;
        }
    }
    return streak;
}

/* ============================================================================
 * Chart.js 팔레트 & 수치 라벨 플러그인 (v1.0.4: 좌우 분산 + 단일 탭 단위 표기)
 * ========================================================================== */
function getChartPalette(forceTheme) {
    const theme = forceTheme || (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    if (theme === 'dark') {
        return {
            text: '#e2e8f0',
            muted: '#94a3b8',
            grid: 'rgba(148, 163, 184, 0.16)',
            surfaceBg: '#101f27',
            surfaceBorder: '#101f27'
        };
    }
    return {
        text: '#0f172a',
        muted: '#64748b',
        grid: 'rgba(148, 163, 184, 0.24)',
        surfaceBg: '#ffffff',
        surfaceBorder: '#ffffff'
    };
}

function drawRoundedPill(ctx, cx, cy, text, bgColor, borderColor, textColor) {
    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
    const metrics = ctx.measureText(text);
    const padX = 5;
    const w = Math.max(20, metrics.width + padX * 2);
    const h = 17;
    const x = cx - w / 2;
    const y = cy - h / 2;
    const r = 6;

    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();

    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = borderColor;
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
}

const valueLabelPlugin = {
    id: 'valueLabelPlugin',
    afterDatasetsDraw(chart, _args, pluginOptions) {
        const { ctx, chartArea } = chart;
        const textColor = pluginOptions?.textColor || '#0f172a';
        const mutedColor = pluginOptions?.mutedColor || '#64748b';
        const surfaceBg = pluginOptions?.surfaceBg || '#ffffff';
        const unitSuffix = pluginOptions?.unitSuffix || '';
        const showZero = Boolean(pluginOptions?.showZero);
        const chartType = chart.config.type;

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        if (chartType === 'doughnut') {
            const meta = chart.getDatasetMeta(0);
            const data = chart.data.datasets[0]?.data || [];
            ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
            meta.data.forEach((arc, i) => {
                const val = Number(data[i]) || 0;
                if (val <= 0 || (arc.endAngle - arc.startAngle) < 0.22) return;
                const pos = arc.tooltipPosition();
                ctx.fillStyle = '#ffffff';
                ctx.fillText(String(val), pos.x, pos.y);
            });
            if (pluginOptions?.centerTitle && meta.data.length > 0) {
                const { x, y } = meta.data[0];
                ctx.fillStyle = textColor;
                ctx.font = '800 17px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
                ctx.fillText(pluginOptions.centerTitle, x, y - 7);
                if (pluginOptions.centerSub) {
                    ctx.fillStyle = mutedColor;
                    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
                    ctx.fillText(pluginOptions.centerSub, x, y + 12);
                }
            }
            ctx.restore();
            return;
        }

        if (chart.options.indexAxis === 'y') {
            const meta = chart.getDatasetMeta(0);
            const data = chart.data.datasets[0]?.data || [];
            ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
            ctx.textAlign = 'left';
            ctx.fillStyle = textColor;
            meta.data.forEach((bar, i) => {
                const val = Number(data[i]) || 0;
                if (val <= 0) return;
                ctx.fillText(`${val}명`, bar.x + 6, bar.y);
            });
            ctx.restore();
            return;
        }

        const isStackedBar = Boolean(pluginOptions?.showStackTotal);
        const stackedTotals = {};
        const stackedTopY = {};
        const lineLabelsByIdx = {};

        chart.data.datasets.forEach((ds, dsIdx) => {
            const meta = chart.getDatasetMeta(dsIdx);
            if (meta.hidden) return;
            const dsType = ds.type || chartType;

            meta.data.forEach((el, i) => {
                const val = Number(ds.data[i]) || 0;
                if (val <= 0 && !showZero) return;

                if (dsType === 'line') {
                    if (!lineLabelsByIdx[i]) lineLabelsByIdx[i] = [];
                    lineLabelsByIdx[i].push({
                        i,
                        x: el.x,
                        y: el.y,
                        val,
                        color: ds.borderColor || '#7c3aed'
                    });
                    return;
                }

                if (isStackedBar && ds.stack === 'att') {
                    if (val <= 0) return;
                    stackedTotals[i] = (stackedTotals[i] || 0) + val;
                    stackedTopY[i] = stackedTopY[i] === undefined ? el.y : Math.min(stackedTopY[i], el.y);
                    const barHeight = Math.abs(el.base - el.y);
                    if (barHeight >= 18) {
                        ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
                        ctx.fillStyle = '#ffffff';
                        ctx.fillText(String(val), el.x, (el.y + el.base) / 2);
                    }
                } else {
                    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
                    ctx.fillStyle = textColor;
                    ctx.fillText(`${val}${unitSuffix}`, el.x, el.y - 10);
                }
            });
        });

        const totalLabelY = {};
        if (isStackedBar) {
            const firstBarMeta = chart.getDatasetMeta(0);
            ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "Pretendard", sans-serif';
            ctx.fillStyle = textColor;
            Object.entries(stackedTotals).forEach(([idxStr, total]) => {
                const i = Number(idxStr);
                const barEl = firstBarMeta.data[i];
                if (!barEl || total <= 0) return;
                const labelY = stackedTopY[i] - 11;
                totalLabelY[i] = labelY;
                ctx.fillText(`${total}명`, barEl.x, labelY);
            });
        }

        const minX = chartArea ? chartArea.left + 16 : 20;
        const maxX = chartArea ? chartArea.right - 16 : 300;
        const minY = chartArea ? chartArea.top + 11 : 12;
        const maxY = chartArea ? chartArea.bottom - 11 : 220;

        Object.values(lineLabelsByIdx).forEach((items) => {
            items.sort((a, b) => a.y - b.y);

            // 2개 추이선(암송·참빛)이 세로로 가까울 때는 좌우로 분산 배치해 겹침 방지
            if (items.length === 2 && Math.abs(items[0].y - items[1].y) < 26) {
                const offsets = [-15, 15];
                items.forEach((item, idx) => {
                    const cx = Math.max(minX, Math.min(maxX, item.x + offsets[idx]));
                    let cy = item.y - 14;
                    if (totalLabelY[item.i] !== undefined && Math.abs(cy - totalLabelY[item.i]) < 16) {
                        cy = item.y + 14;
                    }
                    cy = Math.max(minY, Math.min(maxY, cy));
                    drawRoundedPill(ctx, cx, cy, `${item.val}${unitSuffix}`, surfaceBg, item.color, item.color);
                });
                return;
            }

            const placedY = [];
            items.forEach((item, idx) => {
                let cy = idx === 0 ? item.y - 14 : item.y + 14;
                if (totalLabelY[item.i] !== undefined && Math.abs(cy - totalLabelY[item.i]) < 16) {
                    cy = item.y + 14;
                }
                if (cy > maxY) {
                    cy = Math.max(minY, item.y - 14);
                }
                placedY.forEach((py) => {
                    if (Math.abs(cy - py) < 18) {
                        cy = (py + 19 <= maxY) ? py + 19 : Math.max(minY, py - 19);
                    }
                });
                cy = Math.max(minY, Math.min(maxY, cy));
                placedY.push(cy);
                drawRoundedPill(ctx, item.x, cy, `${item.val}${unitSuffix}`, surfaceBg, item.color, item.color);
            });
        });

        ctx.restore();
    }
};

/* ============================================================================
 * 초기화 · 이벤트 등록
 * ========================================================================== */
export function initReportView(handlers) {
    callbacks = handlers || {};
    ensureViewState();

    // 서브 탭 전환 (주간 / 출결표 / 개인별 누적)
    document.getElementById('reportSubTabBar')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.subtab-btn');
        if (!btn) return;
        state.reportSubTab = btn.dataset.subtab || 'weekly';
        renderReportView();
    });

    // 1) 주간 보고서 컨트롤
    document.getElementById('reportDateSelect')?.addEventListener('change', (e) => {
        if (e.target.value && callbacks.onDateChange) {
            callbacks.onDateChange(e.target.value);
        }
    });

    document.getElementById('trendRangeSelect')?.addEventListener('change', (e) => {
        state.trendRange = Number(e.target.value) || 0;
        renderTrendChart();
    });

    // 3번 차트 전용 5탭 범례 전환 (전체 / 중등반 출석 / 고등반 출석 / 암송 / 참빛)
    document.getElementById('trendTabBar')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.trend-tab-btn');
        if (!btn) return;
        state.trendTab = btn.dataset.trendTab || 'all';
        renderTrendChart();
    });

    const pngLightEl = document.getElementById('pngForceLightToggle');
    if (pngLightEl) {
        pngLightEl.checked = state.pngForceLight;
        pngLightEl.addEventListener('change', () => {
            state.pngForceLight = pngLightEl.checked;
        });
    }

    document.getElementById('btnCopySummaryReport')?.addEventListener('click', () => {
        copyText(normalizeReportText(state.report?.report_text_summary), '반별 요약 보고서가 복사되었습니다.');
    });

    document.getElementById('btnCopyDetailReport')?.addEventListener('click', () => {
        copyText(normalizeReportText(state.report?.report_text_detail), '전체 상세 보고서가 복사되었습니다.');
    });

    document.getElementById('btnDownloadPng')?.addEventListener('click', downloadReportPng);

    document.getElementById('reportPreviewModeGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.reportPreviewMode = btn.dataset.mode === 'detail' ? 'detail' : 'summary';
        renderPreviewBox();
    });

    // 2) 출결표 매트릭스 컨트롤 (아이디어 B)
    document.getElementById('matrixMetricGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.matrixMetric = btn.dataset.metric || 'attendance';
        renderMatrixView();
    });

    document.getElementById('matrixRangeSelect')?.addEventListener('change', (e) => {
        state.matrixRange = e.target.value || 'recent_8';
        renderMatrixView();
    });

    document.getElementById('matrixDivisionFilter')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.matrixDivision = btn.dataset.division || '전체';
        state.matrixClassId = '전체';
        renderMatrixView();
    });

    document.getElementById('matrixClassFilter')?.addEventListener('change', (e) => {
        state.matrixClassId = e.target.value || '전체';
        if (state.matrixClassId !== '전체') {
            const info = getEffectiveClassInfo(state.matrixClassId);
            if (info) state.matrixDivision = info.division;
        }
        renderMatrixView();
    });

    document.getElementById('matrixSearchInput')?.addEventListener('input', (e) => {
        state.matrixSearch = e.target.value;
        renderMatrixView();
    });

    document.getElementById('matrixAbsentOnlyToggle')?.addEventListener('change', (e) => {
        state.matrixAbsentOnly = e.target.checked;
        renderMatrixView();
    });

    document.getElementById('matrixShowInactiveToggle')?.addEventListener('change', (e) => {
        state.matrixShowInactive = e.target.checked;
        renderMatrixView();
    });

    document.getElementById('btnExportMatrixCsv')?.addEventListener('click', exportMatrixCsv);

    document.getElementById('matrixTableContainer')?.addEventListener('scroll', (e) => {
        if (isRestoringMatrixScroll) return;
        const panel = document.getElementById('reportPanelMatrix');
        if (panel && !panel.classList.contains('hidden')) {
            savedMatrixScrollLeft = e.currentTarget.scrollLeft;
        }
    }, { passive: true });

    document.getElementById('matrixTableContainer')?.addEventListener('click', (e) => {
        const cellBtn = e.target.closest('.mx-cell-btn');
        if (cellBtn) {
            openStudentHistoryModal(cellBtn.dataset.memberId, cellBtn.dataset.date || '');
            return;
        }
        const studentBtn = e.target.closest('.mx-student-btn');
        if (studentBtn) {
            openStudentHistoryModal(studentBtn.dataset.memberId, '');
        }
    });

    // 3) 마스터 전용 시상 기준 실시간 미리보기
    const bindDraftUpdate = () => {
        if (!isMaster()) return;
        const cutoff = document.getElementById('cfgCutoffDate')?.value || DEFAULT_AWARD_CONFIG.cutoff_date;
        const perfLate = Math.max(0, parseInt(document.getElementById('cfgPerfectMaxLate')?.value, 10) || 0);
        const regAbsent = Math.max(0, parseInt(document.getElementById('cfgRegularMaxAbsent')?.value, 10) || 0);
        const lateMode = document.getElementById('cfgRegularLateMode')?.value || 'ignore';
        const latePer = Math.max(1, parseInt(document.getElementById('cfgRegularLatePerAbsent')?.value, 10) || 3);

        state.awardConfigDraft = {
            ...state.awardConfigDraft,
            cutoff_date: cutoff,
            perfect_max_late: perfLate,
            regular_max_absent: regAbsent,
            regular_late_mode: lateMode,
            regular_late_per_absent: latePer
        };
        renderPersonalStatsView();
    };

    ['cfgCutoffDate', 'cfgPerfectMaxLate', 'cfgRegularMaxAbsent', 'cfgRegularLateMode', 'cfgRegularLatePerAbsent'].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', bindDraftUpdate);
        document.getElementById(id)?.addEventListener('input', bindDraftUpdate);
    });

    document.getElementById('btnResetAwardConfigPreview')?.addEventListener('click', () => {
        if (!isMaster()) return;
        resetAwardDraftFromSaved();
        renderPersonalStatsView();
        if (callbacks.onToast) callbacks.onToast('서버에 저장된 시상 기준으로 복원했습니다.');
    });

    document.getElementById('btnSaveAwardConfig')?.addEventListener('click', () => {
        if (!isMaster()) return;
        if (callbacks.onSaveAwardConfig) {
            callbacks.onSaveAwardConfig({ ...state.awardConfigDraft });
        }
    });

    // 4) 개인별 누적 · 연말 시상 컨트롤
    document.getElementById('personalPeriodUnitGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.personalPeriodUnit = btn.dataset.unit || 'year';
        state.personalPeriodValue = getDefaultPeriodValue(state.personalPeriodUnit);
        renderPersonalStatsView();
    });

    document.getElementById('personalPeriodValueSelect')?.addEventListener('change', (e) => {
        state.personalPeriodValue = e.target.value;
        renderPersonalStatsView();
    });

    document.getElementById('personalSortSelect')?.addEventListener('change', (e) => {
        state.personalSort = e.target.value || 'award_tier';
        renderPersonalStatsView();
    });

    document.getElementById('personalDivisionFilter')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.personalDivision = btn.dataset.division || '전체';
        state.personalClassId = '전체';
        renderPersonalStatsView();
    });

    document.getElementById('personalClassFilter')?.addEventListener('change', (e) => {
        state.personalClassId = e.target.value || '전체';
        if (state.personalClassId !== '전체') {
            const info = getEffectiveClassInfo(state.personalClassId);
            if (info) state.personalDivision = info.division;
        }
        renderPersonalStatsView();
    });

    document.getElementById('personalSearchInput')?.addEventListener('input', (e) => {
        state.personalSearch = e.target.value;
        renderPersonalStatsView();
    });

    document.getElementById('personalShowInactiveToggle')?.addEventListener('change', (e) => {
        state.personalShowInactive = e.target.checked;
        renderPersonalStatsView();
    });

    document.getElementById('btnCopyPersonalStats')?.addEventListener('click', copyPersonalStatsText);
    document.getElementById('btnExportPersonalCsv')?.addEventListener('click', exportPersonalStatsCsv);

    document.getElementById('personalStatsList')?.addEventListener('click', (e) => {
        const row = e.target.closest('.pstat-row[data-member-id]');
        if (!row) return;
        openStudentHistoryModal(row.dataset.memberId, '');
    });

    // 5) 개인 출결 타임라인 모달 이벤트 (아이디어 A)
    document.getElementById('btnCloseHistoryModal')?.addEventListener('click', closeStudentHistoryModal);
    document.getElementById('btnCloseHistoryFooter')?.addEventListener('click', closeStudentHistoryModal);
    document.getElementById('studentHistoryModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'studentHistoryModal') closeStudentHistoryModal();
    });

    document.getElementById('historyFilterGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        historyModalFilter = btn.dataset.hfilter === 'issues' ? 'issues' : 'all';
        historyModalFocusDate = '';
        renderStudentHistoryModal();
    });

    document.getElementById('historyIncludeBreakToggle')?.addEventListener('change', (e) => {
        historyModalIncludeBreak = e.target.checked;
        renderStudentHistoryModal();
    });

    document.getElementById('btnCopyStudentHistory')?.addEventListener('click', copyStudentHistoryText);
}

/* ============================================================================
 * 메인 렌더 진입점
 * ========================================================================== */
export function renderReportView(opts = {}) {
    ensureViewState();
    const activeSub = state.reportSubTab || 'weekly';

    document.querySelectorAll('#reportSubTabBar .subtab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.subtab === activeSub);
    });
    document.getElementById('reportPanelWeekly')?.classList.toggle('hidden', activeSub !== 'weekly');
    document.getElementById('reportPanelMatrix')?.classList.toggle('hidden', activeSub !== 'matrix');
    document.getElementById('reportPanelPersonal')?.classList.toggle('hidden', activeSub !== 'personal');

    renderWeeklyPanel(opts);
    renderMatrixView();
    renderPersonalStatsView();

    if (historyModalMemberId) {
        renderStudentHistoryModal();
    }
}

/* ============================================================================
 * A. 주간 보고서 · 8개 반 현황판 · 4종 그래프
 * ========================================================================== */
function renderWeeklyPanel(opts = {}) {
    renderDateDropdown();
    const r = state.report;
    if (!r) return;

    const dateDot = r.session_id.replace(/-/g, '.');
    const dayKo = r.day_ko || getDayOfWeekKo(r.session_id);
    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setTxt('reportTitle', `${dateDot} (${dayKo}) 중고등부 주일 출석 보고서`);
    setTxt(
        'reportSubtitle',
        `${r.quarter || getQuarter(r.session_id)} · ${r.session_type}${r.event_note ? ` · ${r.event_note}` : ''} · 활동 학생 ${r.active_total}명`
    );
    setTxt('kpiSite', `${r.site_attended_cnt}/${r.active_total}명 (${(r.attendance_rate * 100).toFixed(1)}%)`);
    setTxt('kpiLateAbsent', `지각 ${r.late_cnt} · 결석 ${r.absent_cnt}`);
    setTxt('kpiMem', `${r.memorization_cnt}명 (${(r.memorization_rate * 100).toFixed(1)}%)`);
    setTxt('kpiChamvit', `${r.chamvit_cnt}명 (${(r.chamvit_rate * 100).toFixed(1)}%)`);
    setTxt('reportBoardMeta', `중등반 ${r.middle_cnt}/${r.middle_total}명 · 고등반 ${r.high_cnt}/${r.high_total}명`);

    renderClassBoard(r);
    renderNameCards(r);
    renderPreviewBox();

    if (state.reportSubTab === 'weekly' || opts.forceTheme) {
        renderAllCharts(r, opts);
    }
}

function renderDateDropdown() {
    const select = document.getElementById('reportDateSelect');
    if (!select) return;

    const today = todayKstStr();
    const sumMap = {};
    (state.weeklySummaries || []).forEach((s) => { sumMap[s.session_id] = s; });
    const sesMap = {};
    (state.sessions || []).forEach((s) => { sesMap[s.session_id] = s; });

    const dateSet = new Set([state.date]);
    Object.keys(sumMap).forEach((d) => dateSet.add(d));
    Object.keys(sesMap).forEach((d) => dateSet.add(d));

    const realized = [];
    const futureScheduled = [];

    Array.from(dateSet).forEach((d) => {
        if (d === state.date || sumMap[d] || d <= today || (sesMap[d] && sesMap[d].finalized_at)) {
            realized.push(d);
        } else {
            futureScheduled.push(d);
        }
    });

    realized.sort().reverse();
    futureScheduled.sort();
    const ordered = [...realized, ...futureScheduled];

    select.innerHTML = ordered.map((d) => {
        const dayKo = getDayOfWeekKo(d);
        const sum = sumMap[d];
        const ses = sesMap[d];
        let suffix = '(미마감)';
        if (sum) {
            suffix = `(${sum.session_type} · 출석 ${sum.site_attended_cnt}명)`;
        } else if (ses && !ses.finalized_at && d > today) {
            suffix = `(예정 · ${ses.session_type}${ses.event_note ? ' ' + ses.event_note : ''})`;
        } else if (ses && ses.session_type !== '정규') {
            suffix = `(${ses.session_type})`;
        }
        return `<option value="${esc(d)}" ${d === state.date ? 'selected' : ''}>${esc(`${d} (${dayKo}) ${suffix}`)}</option>`;
    }).join('');
}

function renderClassBoard(r) {
    const container = document.getElementById('reportClassBoard');
    if (!container) return;

    const list = Array.isArray(r.class_summary) ? r.class_summary : [];
    if (list.length === 0) {
        container.innerHTML = '<div class="muted">분반 현황 데이터가 없습니다.</div>';
        return;
    }

    const renderDivisionBlock = (division, cssKey) => {
        const rows = list.filter((c) => c.division === division);
        const cardsHtml = rows.map((c) => {
            const headCls = getClassTagClass(c.class_id);
            return `
        <div class="board-class-card">
          <div class="board-class-head ${headCls}">
            <span>${esc(c.short_name || c.name)}</span>
            <span>${esc(formatTeacherShort(c.teacher_name))}</span>
          </div>
          <div class="board-class-body">
            <div class="board-stat-item">
              <span>출석</span>
              <strong>${c.site_attended_cnt}/${c.active_total}</strong>
            </div>
            <div class="board-stat-item">
              <span>암송</span>
              <strong>${c.memorization_cnt}</strong>
            </div>
            <div class="board-stat-item">
              <span>참빛</span>
              <strong>${c.chamvit_cnt}</strong>
            </div>
          </div>
        </div>
      `;
        }).join('');

        return `
      <div class="board-division-group">
        <div class="board-division-head ${cssKey}">
          <span class="tag ${getDivisionTagClass(division)}">${esc(division)}</span>
        </div>
        <div class="board-class-grid">${cardsHtml}</div>
      </div>
    `;
    };

    container.innerHTML = renderDivisionBlock('중등반', 'is-middle') + renderDivisionBlock('고등반', 'is-high');
}

function renderNameCards(r) {
    const container = document.getElementById('reportNameCards');
    if (!container) return;

    const classList = Array.isArray(r.class_summary) ? r.class_summary : (state.classes || []);
    const namesMap = r.class_attended_names || {};

    const buildDivAttHtml = (division) => {
        const items = classList.filter((c) => c.division === division);
        return items.map((c) => {
            const names = namesMap[c.class_id] || [];
            return `
        <div class="reason-group-row">
          <span class="tag ${getClassTagClass(c.class_id)}">${esc(c.short_name || c.name)}</span>
          <strong>(${names.length})</strong> ${names.length ? esc(names.join(', ')) : '<span class="muted">없음</span>'}
        </div>
      `;
        }).join('');
    };

    const absentEntries = Object.entries(r.absent_groups || {});
    const absentHtml = absentEntries.length
        ? absentEntries.map(([reason, names]) => `
        <div class="reason-group-row">
          <strong>${esc(reason)} (${names.length})</strong>: ${esc(names.join(', '))}
        </div>
      `).join('')
        : '<span class="muted">결석자 없음</span>';

    container.innerHTML = `
    <div class="name-card">
      <h4>중등반 출석 (${r.middle_cnt}명)</h4>
      ${buildDivAttHtml('중등반')}
    </div>
    <div class="name-card">
      <h4>고등반 출석 (${r.high_cnt}명)</h4>
      ${buildDivAttHtml('고등반')}
    </div>
    <div class="name-card">
      <h4>암송 (${r.memorization_cnt}명)</h4>
      <div class="name-list">${(r.memorization_names || []).length ? esc(r.memorization_names.join(', ')) : '<span class="muted">없음</span>'}</div>
    </div>
    <div class="name-card">
      <h4>참빛 (${r.chamvit_cnt}명)</h4>
      <div class="name-list">${(r.chamvit_names || []).length ? esc(r.chamvit_names.join(', ')) : '<span class="muted">없음</span>'}</div>
    </div>
    ${r.guest_cnt > 0 ? `
      <div class="name-card full">
        <h4>새친구 · 방문 참석 (${r.guest_cnt}명)</h4>
        <div class="name-list">${esc((r.guest_names || []).join(', '))}</div>
      </div>
    ` : ''}
    <div class="name-card full">
      <h4>결석 사유별 명단 (${r.absent_cnt}명)</h4>
      ${absentHtml}
    </div>
  `;
}

function renderPreviewBox() {
    const mode = state.reportPreviewMode || 'summary';
    document.querySelectorAll('#reportPreviewModeGroup .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    const el = document.getElementById('reportTextPreview');
    if (!el || !state.report) return;
    const raw = mode === 'detail'
        ? (state.report.report_text_detail || '')
        : (state.report.report_text_summary || '');
    el.textContent = normalizeReportText(raw);
}

/* ============================================================================
 * 4종 Chart.js 렌더링 (v1.0.4: 9×9px 1줄 범례 + 3번 차트 5탭 전환)
 * ========================================================================== */
function renderAllCharts(r, opts = {}) {
    if (!r || typeof window.Chart === 'undefined') return;
    renderStatusDonut(r, opts);
    renderDivisionBar(r, opts);
    renderTrendChart(opts);
    renderReasonBar(r, opts);
}

function destroyChart(key) {
    if (charts[key]) {
        charts[key].destroy();
        charts[key] = null;
    }
}

function renderStatusDonut(r, opts = {}) {
    destroyChart('status');
    const ctx = document.getElementById('chartStatusDonut');
    if (!ctx) return;
    const pal = getChartPalette(opts.forceTheme);

    charts.status = new window.Chart(ctx, {
        type: 'doughnut',
        plugins: [valueLabelPlugin],
        data: {
            labels: ['정시 출석', '지각', '결석'],
            datasets: [{
                data: [r.on_time_cnt, r.late_cnt, r.absent_cnt],
                backgroundColor: ['#10b981', '#f59e0b', '#64748b'],
                borderWidth: 2,
                borderColor: pal.surfaceBorder
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '58%',
            animation: opts.noAnim ? false : { duration: 220 },
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: {
                        color: pal.text,
                        boxWidth: 9,
                        boxHeight: 9,
                        padding: 10,
                        font: { size: 11, weight: '600' }
                    }
                },
                valueLabelPlugin: {
                    textColor: pal.text,
                    mutedColor: pal.muted,
                    surfaceBg: pal.surfaceBg,
                    centerTitle: `${r.site_attended_cnt}명`,
                    centerSub: `출석 (${(r.attendance_rate * 100).toFixed(1)}%)`
                }
            }
        }
    });
}

function renderDivisionBar(r, opts = {}) {
    destroyChart('division');
    const ctx = document.getElementById('chartDivisionBar');
    if (!ctx) return;
    const pal = getChartPalette(opts.forceTheme);

    const list = Array.isArray(r.class_summary) ? r.class_summary : [];
    const sumDiv = (div, key) => list
        .filter((c) => c.division === div)
        .reduce((acc, c) => acc + (Number(c[key]) || 0), 0);

    const midTotal = r.middle_total || sumDiv('중등반', 'active_total');
    const highTotal = r.high_total || sumDiv('고등반', 'active_total');
    const midSite = r.middle_cnt ?? sumDiv('중등반', 'site_attended_cnt');
    const highSite = r.high_cnt ?? sumDiv('고등반', 'site_attended_cnt');
    const midMem = sumDiv('중등반', 'memorization_cnt');
    const highMem = sumDiv('고등반', 'memorization_cnt');
    const midCham = sumDiv('중등반', 'chamvit_cnt');
    const highCham = sumDiv('고등반', 'chamvit_cnt');

    const maxVal = Math.max(midTotal, highTotal, midSite, highSite, midMem, highMem, midCham, highCham, 1);
    const suggestedMax = Math.ceil(maxVal * 1.2) + 1;

    charts.division = new window.Chart(ctx, {
        type: 'bar',
        plugins: [valueLabelPlugin],
        data: {
            labels: ['중등반', '고등반'],
            datasets: [
                { label: '활동 총원', data: [midTotal, highTotal], backgroundColor: '#94a3b8', borderRadius: 4 },
                { label: '출석', data: [midSite, highSite], backgroundColor: '#10b981', borderRadius: 4 },
                { label: '암송', data: [midMem, highMem], backgroundColor: '#7c3aed', borderRadius: 4 },
                { label: '참빛', data: [midCham, highCham], backgroundColor: '#ea580c', borderRadius: 4 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: opts.noAnim ? false : { duration: 220 },
            layout: { padding: { top: 20 } },
            scales: {
                x: { ticks: { color: pal.text }, grid: { display: false } },
                y: {
                    beginAtZero: true,
                    suggestedMax,
                    ticks: { precision: 0, color: pal.muted },
                    grid: { color: pal.grid }
                }
            },
            plugins: {
                // 9×9px 정사각 색상 아이콘 + 8px 간격으로 모바일 1줄 유지
                legend: {
                    position: 'bottom',
                    labels: {
                        color: pal.text,
                        boxWidth: 9,
                        boxHeight: 9,
                        padding: 8,
                        font: { size: 11, weight: '600' }
                    }
                },
                valueLabelPlugin: { textColor: pal.text, surfaceBg: pal.surfaceBg }
            }
        }
    });
}

function renderTrendChart(opts = {}) {
    ensureViewState();
    const activeTab = state.trendTab || 'all';

    // 하단 5탭 범례 바 활성 상태 동기화
    document.querySelectorAll('#trendTabBar .trend-tab-btn').forEach((btn) => {
        const isAct = btn.dataset.trendTab === activeTab;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-selected', String(isAct));
    });

    destroyChart('trend');
    const ctx = document.getElementById('chartWeeklyTrend');
    if (!ctx) return;
    const pal = getChartPalette(opts.forceTheme);

    let list = [...(state.weeklySummaries || [])];
    if (state.trendRange > 0 && list.length > state.trendRange) {
        list = list.slice(-state.trendRange);
    }

    const labels = list.map((s) => {
        const md = s.session_id.slice(5);
        const dayKo = getDayOfWeekKo(s.session_id);
        return `${md}(${dayKo})${s.count_in_rate ? '' : `·${s.session_type}`}`;
    });

    let chartType = 'bar';
    let datasets = [];
    let isStacked = false;
    let maxVal = 1;
    let pluginCfg = {
        textColor: pal.text,
        surfaceBg: pal.surfaceBg,
        showStackTotal: false,
        unitSuffix: '명',
        showZero: true
    };

    if (activeTab === 'middle') {
        const vals = list.map((s) => s.middle_cnt || 0);
        maxVal = Math.max(...vals, 1);
        datasets = [{
            label: '중등반 출석',
            data: vals,
            backgroundColor: '#f59e0b',
            maxBarThickness: 48,
            borderRadius: 6
        }];
    } else if (activeTab === 'high') {
        const vals = list.map((s) => s.high_cnt || 0);
        maxVal = Math.max(...vals, 1);
        datasets = [{
            label: '고등반 출석',
            data: vals,
            backgroundColor: '#10b981',
            maxBarThickness: 48,
            borderRadius: 6
        }];
    } else if (activeTab === 'mem') {
        chartType = 'line';
        const vals = list.map((s) => s.memorization_cnt || 0);
        maxVal = Math.max(...vals, 1);
        datasets = [{
            label: '암송',
            data: vals,
            borderColor: '#7c3aed',
            backgroundColor: 'rgba(124, 58, 237, 0.14)',
            fill: true,
            borderWidth: 2.6,
            tension: 0.25,
            pointRadius: 5,
            pointBackgroundColor: '#7c3aed'
        }];
    } else if (activeTab === 'chamvit') {
        chartType = 'line';
        const vals = list.map((s) => s.chamvit_cnt || 0);
        maxVal = Math.max(...vals, 1);
        datasets = [{
            label: '참빛',
            data: vals,
            borderColor: '#ea580c',
            backgroundColor: 'rgba(234, 88, 12, 0.14)',
            fill: true,
            borderWidth: 2.6,
            tension: 0.25,
            pointRadius: 5,
            pointBackgroundColor: '#ea580c'
        }];
    } else {
        // 'all': 전체 통합 (중등+고등 누적 막대 + 암송/참빛 추이선)
        isStacked = true;
        maxVal = Math.max(
            ...list.map((s) => Math.max((s.middle_cnt || 0) + (s.high_cnt || 0), s.memorization_cnt || 0, s.chamvit_cnt || 0)),
            1
        );
        datasets = [
            {
                label: '중등반 출석',
                data: list.map((s) => s.middle_cnt || 0),
                backgroundColor: '#f59e0b',
                stack: 'att',
                order: 3,
                maxBarThickness: 48,
                borderRadius: 4
            },
            {
                label: '고등반 출석',
                data: list.map((s) => s.high_cnt || 0),
                backgroundColor: '#10b981',
                stack: 'att',
                order: 3,
                maxBarThickness: 48,
                borderRadius: 4
            },
            {
                type: 'line',
                label: '암송',
                data: list.map((s) => s.memorization_cnt || 0),
                borderColor: '#7c3aed',
                backgroundColor: '#7c3aed',
                borderWidth: 2.4,
                tension: 0.25,
                pointRadius: 4,
                stack: 'mem',
                order: 2
            },
            {
                type: 'line',
                label: '참빛',
                data: list.map((s) => s.chamvit_cnt || 0),
                borderColor: '#ea580c',
                backgroundColor: '#ea580c',
                borderWidth: 2.4,
                tension: 0.25,
                pointRadius: 4,
                stack: 'chamvit',
                order: 1
            }
        ];
        pluginCfg = {
            textColor: pal.text,
            surfaceBg: pal.surfaceBg,
            showStackTotal: true,
            unitSuffix: '',
            showZero: false
        };
    }

    const suggestedMax = Math.ceil(maxVal * 1.28) + 1;

    charts.trend = new window.Chart(ctx, {
        type: chartType,
        plugins: [valueLabelPlugin],
        data: {
            labels,
            datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: opts.noAnim ? false : { duration: 220 },
            layout: { padding: { top: 26, bottom: 4, left: 6, right: 6 } },
            scales: {
                x: { stacked: isStacked, ticks: { color: pal.text }, grid: { display: false } },
                y: {
                    stacked: isStacked,
                    beginAtZero: true,
                    suggestedMax,
                    ticks: { precision: 0, color: pal.muted },
                    grid: { color: pal.grid }
                }
            },
            plugins: {
                // 3번 차트 기본 범례는 숨기고 하단 #trendTabBar 5탭이 범례 역할 수행
                legend: { display: false },
                valueLabelPlugin: pluginCfg
            }
        }
    });
}

function renderReasonBar(r, opts = {}) {
    destroyChart('reason');
    const ctx = document.getElementById('chartReasonBar');
    if (!ctx) return;
    const pal = getChartPalette(opts.forceTheme);

    const entries = Object.entries(r.reason_counts || {}).sort((a, b) => b[1] - a[1]);
    const colorMap = {};
    (state.reasons || []).forEach((item) => { colorMap[item.label] = item.color_hex; });

    const labels = entries.length ? entries.map(([k]) => k) : ['결석 사유 기록 없음'];
    const values = entries.length ? entries.map(([, v]) => v) : [0];
    const colors = entries.length ? entries.map(([k]) => colorMap[k] || '#64748b') : ['#94a3b8'];

    const maxVal = Math.max(...values, 1);
    const suggestedMax = Math.ceil(maxVal * 1.18) + 1;

    charts.reason = new window.Chart(ctx, {
        type: 'bar',
        plugins: [valueLabelPlugin],
        data: {
            labels,
            datasets: [{
                label: '인원(명)',
                data: values,
                backgroundColor: colors,
                borderRadius: 6,
                maxBarThickness: 30
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            animation: opts.noAnim ? false : { duration: 220 },
            layout: { padding: { right: 38 } },
            scales: {
                x: {
                    beginAtZero: true,
                    suggestedMax,
                    ticks: { precision: 0, color: pal.muted },
                    grid: { color: pal.grid }
                },
                y: { ticks: { color: pal.text }, grid: { display: false } }
            },
            plugins: {
                legend: { display: false },
                valueLabelPlugin: { textColor: pal.text, surfaceBg: pal.surfaceBg }
            }
        }
    });
}

/* ============================================================================
 * B. 출결표 (날짜 × 학생 매트릭스 · 아이디어 B)
 * ========================================================================== */
function renderMatrixRangeSelect() {
    const sel = document.getElementById('matrixRangeSelect');
    if (!sel) return;

    const years = getAvailableYears();
    const options = [
        { value: 'recent_8', label: '최근 8주' },
        { value: 'recent_13', label: '최근 13주 (1분기)' }
    ];
    years.forEach((y) => {
        options.push({ value: `${y}-Q1`, label: `${y}년 1분기 (1~3월)` });
        options.push({ value: `${y}-Q2`, label: `${y}년 2분기 (4~6월)` });
        options.push({ value: `${y}-Q3`, label: `${y}년 3분기 (7~9월)` });
        options.push({ value: `${y}-Q4`, label: `${y}년 4분기 (10~12월)` });
    });
    options.push({ value: 'all', label: '전체 누적' });

    const valid = new Set(options.map((o) => o.value));
    if (!valid.has(state.matrixRange)) state.matrixRange = 'recent_8';

    sel.innerHTML = options
        .map((o) => `<option value="${esc(o.value)}" ${o.value === state.matrixRange ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('');

    const found = options.find((o) => o.value === state.matrixRange);
    return found ? found.label : state.matrixRange;
}

function renderMatrixFilters() {
    document.querySelectorAll('#matrixMetricGroup .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.metric === state.matrixMetric);
    });

    document.querySelectorAll('#matrixDivisionFilter .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.division === state.matrixDivision);
    });

    const sel = document.getElementById('matrixClassFilter');
    if (sel) {
        const classes = (state.classes || []).filter(
            (c) => state.matrixDivision === '전체' || c.division === state.matrixDivision
        );
        const opts = ['<option value="전체">전체 분반</option>'];
        classes.forEach((c) => {
            opts.push(`<option value="${esc(c.class_id)}" ${state.matrixClassId === c.class_id ? 'selected' : ''}>${esc(c.name)}</option>`);
        });
        sel.innerHTML = opts.join('');
    }
}

function renderMatrixLegend(metric) {
    const el = document.getElementById('matrixLegendBar');
    if (!el) return;

    let itemsHtml = '';
    if (metric === 'memorization') {
        itemsHtml = `
      <span class="matrix-legend-chip"><span class="mx-sym is-mem">O</span> 암송 완료</span>
      <span class="matrix-legend-chip"><span class="mx-sym is-empty">·</span> 미완료</span>
    `;
    } else if (metric === 'chamvit') {
        itemsHtml = `
      <span class="matrix-legend-chip"><span class="mx-sym is-chamvit">O</span> 참빛 완료</span>
      <span class="matrix-legend-chip"><span class="mx-sym is-empty">·</span> 미완료</span>
    `;
    } else {
        itemsHtml = `
      <span class="matrix-legend-chip"><span class="mx-sym is-present">●</span> 정시</span>
      <span class="matrix-legend-chip"><span class="mx-sym is-late">▲</span> 지각</span>
      <span class="matrix-legend-chip"><span class="mx-sym is-absent">✕</span> 결석</span>
      <span class="matrix-legend-chip"><span class="mx-sym is-empty">·</span> 미체크/미등록</span>
    `;
    }

    el.innerHTML = `
    <div class="matrix-legend-items">${itemsHtml}</div>
    <span class="muted" style="margin:0;">칸 클릭 시 개인 상세 타임라인 열림</span>
  `;
}

function renderMatrixView() {
    ensureViewState();
    const rangeLabel = renderMatrixRangeSelect();
    renderMatrixFilters();

    const metric = state.matrixMetric || 'attendance';
    renderMatrixLegend(metric);

    const container = document.getElementById('matrixTableContainer');
    const badgeEl = document.getElementById('matrixPeriodBadge');
    if (!container) return;

    const panel = document.getElementById('reportPanelMatrix');
    const isMatrixVisible = Boolean(panel && !panel.classList.contains('hidden'));
    if (isMatrixVisible && container.scrollLeft > 0) {
        savedMatrixScrollLeft = container.scrollLeft;
    }
    const targetScrollLeft = savedMatrixScrollLeft;

    const { byMember } = buildCompactLogIndex();
    const allRegularSessions = getRealizedSessions({ includeNonRegular: false });
    let targetSessions = [...allRegularSessions];

    if (state.matrixRange === 'recent_8') {
        targetSessions = targetSessions.slice(-8);
    } else if (state.matrixRange === 'recent_13') {
        targetSessions = targetSessions.slice(-13);
    } else if (/^\d{4}-Q[1-4]$/.test(state.matrixRange)) {
        targetSessions = targetSessions.filter((s) => getQuarter(s.session_id) === state.matrixRange);
    }

    if (badgeEl) badgeEl.textContent = `${rangeLabel} · ${targetSessions.length}회`;

    if (targetSessions.length === 0) {
        lastMatrixExport = { dates: [], rows: [], metric, rangeLabel };
        container.innerHTML = '<div style="padding:18px;" class="muted">선택한 구간에 기록된 정규 예배가 없습니다.</div>';
        return;
    }

    const filteredMembers = (state.members || [])
        .filter((m) => {
            if (!state.matrixShowInactive && (!m.active || m.group_status !== '활동')) return false;
            if (state.matrixDivision !== '전체' && m.division !== state.matrixDivision) return false;
            if (state.matrixClassId !== '전체' && m.class_id !== state.matrixClassId) return false;
            if (!matchesKoreanQuery(m.name, state.matrixSearch)) return false;

            if (state.matrixAbsentOnly) {
                const mLogs = byMember[m.member_id] || {};
                const joinedAt = m.joined_at || CONFIG.REGIME_START_DATE;
                const hasAbsent = targetSessions.some((s) => {
                    if (s.session_id < joinedAt) return false;
                    const log = mLogs[s.session_id];
                    return (log && log.status === '결석') || (!log && Boolean(s.finalized_at));
                });
                if (!hasAbsent) return false;
            }
            return true;
        })
        .sort((a, b) => {
            const oa = Number(a.sort_order) || 999;
            const ob = Number(b.sort_order) || 999;
            if (oa !== ob) return oa - ob;
            return a.name.localeCompare(b.name, 'ko');
        });

    if (filteredMembers.length === 0) {
        lastMatrixExport = { dates: targetSessions, rows: [], metric, rangeLabel };
        container.innerHTML = '<div style="padding:18px;" class="muted">조건에 맞는 학생이 없습니다.</div>';
        return;
    }

    const colTotals = targetSessions.map(() => 0);

    const theadCols = targetSessions.map((s) => {
        const md = s.session_id.slice(5).replace('-', '/');
        const dayKo = getDayOfWeekKo(s.session_id);
        return `<th class="mx-date-th">${esc(md)}<span class="mx-date-day">(${esc(dayKo)})</span></th>`;
    }).join('');

    const sumHeaderLabel = metric === 'memorization' ? '암송합' : (metric === 'chamvit' ? '참빛합' : '출석/결석');
    const exportRows = [];

    const tbodyHtml = filteredMembers.map((m) => {
        const cInfo = getEffectiveClassInfo(m.class_id);
        const mLogs = byMember[m.member_id] || {};
        const joinedAt = m.joined_at || CONFIG.REGIME_START_DATE;
        const streak = computeRecentAbsentStreak(m, allRegularSessions, byMember);

        let presentCnt = 0;
        let absentCnt = 0;
        let memCnt = 0;
        let chamCnt = 0;
        const csvCells = [];

        const cellsHtml = targetSessions.map((s, colIdx) => {
            const sid = s.session_id;
            const log = mLogs[sid];
            const beforeJoin = sid < joinedAt;

            if (beforeJoin && !log) {
                csvCells.push('-');
                return `<td><button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(sid)} 등록 전"><span class="mx-sym is-empty">-</span></button></td>`;
            }

            if (metric === 'memorization') {
                const done = Boolean(log && log.mem);
                if (done) {
                    memCnt++;
                    colTotals[colIdx]++;
                }
                csvCells.push(done ? 'O' : 'X');
                return `
          <td>
            <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 암송 ${done ? 'O' : 'X'}`)}">
              <span class="mx-sym ${done ? 'is-mem' : 'is-empty'}">${done ? 'O' : '·'}</span>
            </button>
          </td>
        `;
            }

            if (metric === 'chamvit') {
                const done = Boolean(log && log.chamvit);
                if (done) {
                    chamCnt++;
                    colTotals[colIdx]++;
                }
                csvCells.push(done ? 'O' : 'X');
                return `
          <td>
            <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 참빛 ${done ? 'O' : 'X'}`)}">
              <span class="mx-sym ${done ? 'is-chamvit' : 'is-empty'}">${done ? 'O' : '·'}</span>
            </button>
          </td>
        `;
            }

            const st = log?.status || (s.finalized_at ? '결석' : '');
            const reasonTxt = [log?.reasonLabel, log?.reasonDetail].filter(Boolean).join('·');

            if (st === '출석') {
                presentCnt++;
                colTotals[colIdx]++;
                csvCells.push('출석');
                return `
          <td>
            <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 정시 출석`)}">
              <span class="mx-sym is-present">●</span>
            </button>
          </td>
        `;
            }

            if (st === '지각') {
                presentCnt++;
                colTotals[colIdx]++;
                csvCells.push('지각');
                return `
          <td>
            <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 지각${reasonTxt ? ' (' + reasonTxt + ')' : ''}`)}">
              <span class="mx-sym is-late">▲</span>
            </button>
          </td>
        `;
            }

            if (st === '결석') {
                absentCnt++;
                const shortR = log?.reasonLabel || '';
                csvCells.push(reasonTxt ? `결석(${reasonTxt})` : '결석');
                return `
          <td>
            <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 결석${reasonTxt ? ' (' + reasonTxt + ')' : ''}`)}">
              <span class="mx-sym is-absent">✕</span>
              ${shortR ? `<span class="mx-sub-reason">${esc(shortR)}</span>` : ''}
            </button>
          </td>
        `;
            }

            csvCells.push('');
            return `
        <td>
          <button type="button" class="mx-cell-btn" data-member-id="${esc(m.member_id)}" data-date="${esc(sid)}" title="${esc(`${m.name} · ${sid} 미체크`)}">
            <span class="mx-sym is-empty">·</span>
          </button>
        </td>
      `;
        }).join('');

        const sumCellTxt = metric === 'memorization'
            ? `${memCnt}회`
            : (metric === 'chamvit' ? `${chamCnt}회` : `${presentCnt} / ${absentCnt}`);

        exportRows.push({
            name: m.name,
            className: cInfo ? cInfo.name : m.class_id,
            grade: m.grade || '',
            streak,
            cells: csvCells,
            summary: sumCellTxt
        });

        return `
      <tr class="${m.active ? '' : 'row-inactive'}">
        <td class="mx-col-sticky">
          <button type="button" class="mx-student-btn" data-member-id="${esc(m.member_id)}">
            <span class="mx-student-top">
              <strong>${esc(m.name)}</strong>
              ${m.grade ? `<span class="tag">${esc(m.grade)}</span>` : ''}
            </span>
            <span class="mx-student-sub">
              <span class="tag ${getClassTagClass(m.class_id)}">${esc(cInfo ? cInfo.short_name : m.class_id)}</span>
              ${streak >= 2 ? `<span class="tag tag-streak-warn" title="${streak}주 연속 결석">${streak}주 연속<span class="mx-streak-suffix"> 결석</span></span>` : ''}
            </span>
          </button>
        </td>
        ${cellsHtml}
        <td class="mx-col-sum">${esc(sumCellTxt)}</td>
      </tr>
    `;
    }).join('');

    const tfootCols = colTotals.map((cnt) => `<td>${cnt}명</td>`).join('');

    container.innerHTML = `
    <table class="matrix-table">
      <thead>
        <tr>
          <th class="mx-col-sticky">학생 · 분반 (${filteredMembers.length}명)</th>
          ${theadCols}
          <th class="mx-col-sum">${esc(sumHeaderLabel)}</th>
        </tr>
      </thead>
      <tbody>${tbodyHtml}</tbody>
      <tfoot>
        <tr>
          <td class="mx-col-sticky">날짜별 합계</td>
          ${tfootCols}
          <td class="mx-col-sum">${targetSessions.length}회</td>
        </tr>
      </tfoot>
    </table>
  `;

    if (isMatrixVisible && targetScrollLeft > 0) {
        isRestoringMatrixScroll = true;
        const applyScroll = () => {
            const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
            const clamped = Math.min(targetScrollLeft, maxLeft);
            container.scrollLeft = clamped;
            savedMatrixScrollLeft = clamped;
        };
        applyScroll();
        requestAnimationFrame(() => {
            applyScroll();
            isRestoringMatrixScroll = false;
        });
    }

    lastMatrixExport = { dates: targetSessions, rows: exportRows, metric, rangeLabel };
}

function exportMatrixCsv() {
    if (!lastMatrixExport.rows.length || !lastMatrixExport.dates.length) {
        if (callbacks.onToast) callbacks.onToast('내보낼 출결표 데이터가 없습니다.');
        return;
    }

    const metricName = lastMatrixExport.metric === 'memorization'
        ? '암송'
        : (lastMatrixExport.metric === 'chamvit' ? '참빛' : '출석');

    const headers = [
        '이름', '분반', '학년', '연속결석',
        ...lastMatrixExport.dates.map((s) => `${s.session_id}(${getDayOfWeekKo(s.session_id)})`),
        '요약'
    ];
    const csvRows = [headers.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')];

    lastMatrixExport.rows.forEach((r) => {
        const cols = [
            r.name,
            r.className,
            r.grade,
            r.streak >= 2 ? `${r.streak}주 연속` : '',
            ...r.cells,
            r.summary
        ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
        csvRows.push(cols.join(','));
    });

    const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.download = `중고등부_출결표_${metricName}_${state.matrixRange || 'all'}.csv`;
    link.href = URL.createObjectURL(blob);
    link.click();
    URL.revokeObjectURL(link.href);

    if (callbacks.onToast) callbacks.onToast(`출결표(${metricName}) CSV 파일이 저장되었습니다.`);
}

/* ============================================================================
 * C. 개인별 누적 · 연말 시상 집계 엔진 (개근 · 정근 · 암송 · 참빛 · 연속결석)
 * ========================================================================== */
function getActiveAwardConfig() {
    return isMaster() ? (state.awardConfigDraft || DEFAULT_AWARD_CONFIG) : (state.awardConfig || DEFAULT_AWARD_CONFIG);
}

function isAwardDraftDirty() {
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

function formatAwardConfigSummary(cfg) {
    const startDot = CONFIG.REGIME_START_DATE.replace(/-/g, '.');
    const endDot = String(cfg.cutoff_date || '2027-12-26').replace(/-/g, '.');
    let lateDesc = '지각 미포함';
    if (cfg.regular_late_mode === 'add_to_absent') {
        lateDesc = '결석+지각 합산';
    } else if (cfg.regular_late_mode === 'convert') {
        lateDesc = `지각 ${cfg.regular_late_per_absent}회=결석 1회`;
    }
    return `${startDot} ~ ${endDot} · 개근(결석 0 · 지각 ${cfg.perfect_max_late}↓) · 정근(결석 ${cfg.regular_max_absent}↓ · ${lateDesc})`;
}

function renderAwardControlBar() {
    const cfg = getActiveAwardConfig();
    const summaryEl = document.getElementById('awardConfigSummaryText');
    if (summaryEl) summaryEl.textContent = formatAwardConfigSummary(cfg);

    const updatedEl = document.getElementById('awardConfigUpdatedBadge');
    if (updatedEl) {
        if (isMaster() && isAwardDraftDirty()) {
            updatedEl.textContent = '미저장 미리보기 중 — [전체 교사 화면에 기준 저장]을 눌러 반영';
        } else if (state.awardConfig?.updated_at) {
            updatedEl.textContent = `적용: ${state.awardConfig.updated_at.slice(0, 16)} (${state.awardConfig.updated_by || '관리자'})`;
        } else {
            updatedEl.textContent = '기본 기준 적용 중';
        }
    }

    const card = document.getElementById('masterAwardControlCard');
    if (!card) return;
    if (!isMaster()) {
        card.classList.add('hidden');
        return;
    }
    card.classList.remove('hidden');

    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el && document.activeElement !== el) el.value = v;
    };
    setVal('cfgCutoffDate', cfg.cutoff_date || '2027-12-26');
    setVal('cfgPerfectMaxLate', cfg.perfect_max_late ?? 2);
    setVal('cfgRegularMaxAbsent', cfg.regular_max_absent ?? 3);
    setVal('cfgRegularLateMode', cfg.regular_late_mode || 'ignore');
    setVal('cfgRegularLatePerAbsent', cfg.regular_late_per_absent ?? 3);

    const perWrap = document.getElementById('cfgRegularLatePerAbsentWrap');
    if (perWrap) {
        perWrap.classList.toggle('hidden', (cfg.regular_late_mode || 'ignore') !== 'convert');
    }
}

function getAvailableYears() {
    const years = new Set(['2027']);
    (state.sessions || []).forEach((s) => {
        if (s.session_id && s.session_id >= CONFIG.REGIME_START_DATE) {
            years.add(s.session_id.slice(0, 4));
        }
    });
    return Array.from(years).sort().reverse();
}

function getPeriodOptionsForUnit(unit) {
    const years = getAvailableYears();
    if (unit === 'year') {
        return years.map((y) => ({
            value: y,
            label: y === '2027' ? '2027년 전체 (27.01.03~)' : `${y}년 전체`
        }));
    }
    if (unit === 'quarter') {
        const out = [];
        years.forEach((y) => {
            out.push({ value: `${y}-Q1`, label: `${y}년 1분기 (1~3월)` });
            out.push({ value: `${y}-Q2`, label: `${y}년 2분기 (4~6월)` });
            out.push({ value: `${y}-Q3`, label: `${y}년 3분기 (7~9월)` });
            out.push({ value: `${y}-Q4`, label: `${y}년 4분기 (10~12월)` });
        });
        return out;
    }
    const out = [];
    const ascYears = [...years].sort();
    ascYears.forEach((y) => {
        for (let m = 1; m <= 12; m++) {
            const mm = String(m).padStart(2, '0');
            out.push({ value: `${y}-${mm}`, label: `${y}년 ${m}월` });
        }
    });
    return out;
}

function getDefaultPeriodValue(unit) {
    const options = getPeriodOptionsForUnit(unit);
    const validSet = new Set(options.map((o) => o.value));
    if (state.date && state.date >= CONFIG.REGIME_START_DATE) {
        const candidate = unit === 'year'
            ? state.date.slice(0, 4)
            : unit === 'quarter'
                ? getQuarter(state.date)
                : state.date.slice(0, 7);
        if (validSet.has(candidate)) return candidate;
    }
    if (unit === 'year') return '2027';
    if (unit === 'quarter') return '2027-Q1';
    return '2027-01';
}

function getPeriodStartFallback(unit, val) {
    if (unit === 'year') return val === '2027' ? CONFIG.REGIME_START_DATE : `${val}-01-01`;
    if (unit === 'quarter') {
        const [y, qStr] = String(val).split('-Q');
        const q = Number(qStr) || 1;
        const startMonth = String((q - 1) * 3 + 1).padStart(2, '0');
        if (y === '2027' && q === 1) return CONFIG.REGIME_START_DATE;
        return `${y}-${startMonth}-01`;
    }
    return val === '2027-01' ? CONFIG.REGIME_START_DATE : `${val}-01`;
}

function renderPersonalPeriodControls() {
    const unit = ['year', 'quarter', 'month'].includes(state.personalPeriodUnit)
        ? state.personalPeriodUnit
        : 'year';
    state.personalPeriodUnit = unit;

    document.querySelectorAll('#personalPeriodUnitGroup .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.unit === unit);
    });

    const options = getPeriodOptionsForUnit(unit);
    const validSet = new Set(options.map((o) => o.value));
    if (!validSet.has(state.personalPeriodValue)) {
        state.personalPeriodValue = getDefaultPeriodValue(unit);
    }

    const select = document.getElementById('personalPeriodValueSelect');
    if (select) {
        select.innerHTML = options
            .map((o) => `<option value="${esc(o.value)}" ${o.value === state.personalPeriodValue ? 'selected' : ''}>${esc(o.label)}</option>`)
            .join('');
    }

    const found = options.find((o) => o.value === state.personalPeriodValue);
    return found ? found.label : state.personalPeriodValue;
}

function renderPersonalClassFilter() {
    document.querySelectorAll('#personalDivisionFilter .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.division === state.personalDivision);
    });

    const sel = document.getElementById('personalClassFilter');
    if (!sel) return;
    const filteredClasses = (state.classes || []).filter(
        (c) => state.personalDivision === '전체' || c.division === state.personalDivision
    );
    const opts = ['<option value="전체">전체 분반</option>'];
    filteredClasses.forEach((c) => {
        opts.push(`<option value="${esc(c.class_id)}" ${state.personalClassId === c.class_id ? 'selected' : ''}>${esc(c.name)}</option>`);
    });
    sel.innerHTML = opts.join('');
}

function evaluateAwardTier(row, totalSessions, cfg) {
    if (totalSessions <= 0) return 'none';
    if (row.is_midyear) return 'midyear';

    const perfMaxLate = Math.max(0, Number(cfg.perfect_max_late ?? 2));
    const regMaxAbsent = Math.max(0, Number(cfg.regular_max_absent ?? 3));
    const lateMode = cfg.regular_late_mode || 'ignore';
    const latePerAbsent = Math.max(1, Number(cfg.regular_late_per_absent ?? 3));

    if (row.eff_absent === 0 && row.late <= perfMaxLate) {
        return 'perfect';
    }

    let penalty = row.eff_absent;
    if (lateMode === 'add_to_absent') {
        penalty = row.eff_absent + row.late;
    } else if (lateMode === 'convert') {
        penalty = row.eff_absent + Math.floor(row.late / latePerAbsent);
    }

    return penalty <= regMaxAbsent ? 'regular' : 'none';
}

function computePersonalStats() {
    const unit = state.personalPeriodUnit || 'year';
    const val = state.personalPeriodValue || '2027';
    const cfg = getActiveAwardConfig();
    const cutoffDate = cfg.cutoff_date || '2027-12-26';

    const { byMember } = buildCompactLogIndex();
    const allRegularUpToCutoff = getRealizedSessions({ includeNonRegular: false, cutoffDate });

    const matchedSessions = allRegularUpToCutoff.filter((s) => {
        const sid = s.session_id;
        if (unit === 'year') return sid.slice(0, 4) === val;
        if (unit === 'quarter') return getQuarter(sid) === val;
        return sid.slice(0, 7) === val;
    });

    const validDatesList = matchedSessions.map((s) => s.session_id);
    const totalSessions = validDatesList.length;
    const firstSessionDate = totalSessions > 0 ? validDatesList[0] : getPeriodStartFallback(unit, val);

    const rows = (state.members || []).map((m) => {
        const mLogs = byMember[m.member_id] || {};
        const joinedAt = m.joined_at || CONFIG.REGIME_START_DATE;

        let onTime = 0;
        let late = 0;
        let loggedAbsent = 0;
        let mem = 0;
        let chamvit = 0;
        let sinceSite = 0;

        validDatesList.forEach((sid) => {
            const log = mLogs[sid];
            if (!log) return;
            if (log.status === '출석') onTime++;
            else if (log.status === '지각') late++;
            else if (log.status === '결석') loggedAbsent++;

            if (log.mem) mem++;
            if (log.chamvit) chamvit++;
            if ((log.status === '출석' || log.status === '지각') && sid >= joinedAt) {
                sinceSite++;
            }
        });

        const site = onTime + late;
        const isMidYear = joinedAt > firstSessionDate;

        const sinceTotal = validDatesList.filter((d) => d >= joinedAt).length;
        const clampedSinceSite = Math.min(sinceSite, sinceTotal);
        const sinceAbsent = Math.max(0, sinceTotal - clampedSinceSite);
        const sinceRate = sinceTotal > 0 ? clampedSinceSite / sinceTotal : 0;

        const effAbsent = Math.max(0, totalSessions - site);
        const rate = totalSessions > 0 ? site / totalSessions : 0;
        const recentStreak = computeRecentAbsentStreak(m, allRegularUpToCutoff, byMember);

        const baseRow = {
            ...m,
            on_time: onTime,
            late,
            site,
            logged_absent: loggedAbsent,
            eff_absent: effAbsent,
            display_absent: isMidYear ? sinceAbsent : effAbsent,
            mem,
            chamvit,
            rate,
            is_midyear: isMidYear,
            since_total: sinceTotal,
            since_site: clampedSinceSite,
            since_rate: sinceRate,
            recent_streak: recentStreak
        };

        baseRow.award_tier = evaluateAwardTier(baseRow, totalSessions, cfg);
        return baseRow;
    });

    return { totalSessions, rows, cfg };
}

function getTierOrder(tier) {
    if (tier === 'perfect') return 1;
    if (tier === 'regular') return 2;
    if (tier === 'midyear') return 3;
    return 4;
}

function sortPersonalRows(rows, sortKey) {
    const copied = [...rows];
    return copied.sort((a, b) => {
        if (sortKey === 'name_asc') {
            return a.name.localeCompare(b.name, 'ko');
        }
        if (sortKey === 'class_asc') {
            const ca = getEffectiveClassInfo(a.class_id)?.order ?? 99;
            const cb = getEffectiveClassInfo(b.class_id)?.order ?? 99;
            if (ca !== cb) return ca - cb;
            const ga = parseGradeRank(a.grade);
            const gb = parseGradeRank(b.grade);
            if (ga !== gb) return ga - gb;
            return a.name.localeCompare(b.name, 'ko');
        }
        if (sortKey === 'ontime_desc') {
            if (b.on_time !== a.on_time) return b.on_time - a.on_time;
            if (a.late !== b.late) return a.late - b.late;
            if (b.site !== a.site) return b.site - a.site;
        } else if (sortKey === 'mem_desc') {
            if (b.mem !== a.mem) return b.mem - a.mem;
            if (b.site !== a.site) return b.site - a.site;
            if (b.chamvit !== a.chamvit) return b.chamvit - a.chamvit;
        } else if (sortKey === 'chamvit_desc') {
            if (b.chamvit !== a.chamvit) return b.chamvit - a.chamvit;
            if (b.site !== a.site) return b.site - a.site;
            if (b.mem !== a.mem) return b.mem - a.mem;
        } else if (sortKey === 'rate_desc') {
            const ra = a.is_midyear ? a.since_rate : a.rate;
            const rb = b.is_midyear ? b.since_rate : b.rate;
            if (Math.abs(rb - ra) > 1e-9) return rb - ra;
            if (b.site !== a.site) return b.site - a.site;
        } else if (sortKey === 'site_desc') {
            if (b.site !== a.site) return b.site - a.site;
            if (b.on_time !== a.on_time) return b.on_time - a.on_time;
            if (a.late !== b.late) return a.late - b.late;
        } else {
            const ta = getTierOrder(a.award_tier);
            const tb = getTierOrder(b.award_tier);
            if (ta !== tb) return ta - tb;
            if (b.site !== a.site) return b.site - a.site;
            if (b.on_time !== a.on_time) return b.on_time - a.on_time;
            if (a.late !== b.late) return a.late - b.late;
        }
        return a.name.localeCompare(b.name, 'ko');
    });
}

function getAwardTop(rows, field) {
    const maxVal = rows.reduce((mx, r) => Math.max(mx, r[field] || 0), 0);
    if (maxVal <= 0) return { value: 0, names: [] };
    const names = rows
        .filter((r) => (r[field] || 0) === maxVal)
        .map((r) => r.name)
        .sort((a, b) => a.localeCompare(b, 'ko'));
    return { value: maxVal, names };
}

function renderPersonalStatsView() {
    renderAwardControlBar();
    const periodLabel = renderPersonalPeriodControls();
    renderPersonalClassFilter();

    const sortEl = document.getElementById('personalSortSelect');
    if (sortEl) sortEl.value = state.personalSort || 'award_tier';

    const { totalSessions, rows, cfg } = computePersonalStats();
    lastPersonalTotalSessions = totalSessions;

    const badgeEl = document.getElementById('personalSessionCountBadge');
    if (badgeEl) badgeEl.textContent = `기준 ${totalSessions}회`;

    const infoEl = document.getElementById('personalSessionInfo');
    if (infoEl) {
        infoEl.textContent = `${periodLabel} (~${cfg.cutoff_date}) · 정규 예배 ${totalSessions}회 기준 · 학생을 누르면 날짜별 상세 이력이 열립니다.`;
    }

    const awardPool = rows.filter((m) => state.personalShowInactive || (m.active && m.group_status === '활동'));
    const perfectNames = awardPool
        .filter((m) => m.award_tier === 'perfect')
        .map((m) => m.name)
        .sort((a, b) => a.localeCompare(b, 'ko'));
    const regularNames = awardPool
        .filter((m) => m.award_tier === 'regular')
        .map((m) => m.name)
        .sort((a, b) => a.localeCompare(b, 'ko'));
    const topMem = getAwardTop(awardPool, 'mem');
    const topChamvit = getAwardTop(awardPool, 'chamvit');

    const awardEl = document.getElementById('personalAwardCards');
    if (awardEl) {
        awardEl.innerHTML = `
      <div class="award-card card-perfect">
        <div class="award-card-head">
          <span class="award-title">출석 개근 (결석 0 · 지각 ${cfg.perfect_max_late}↓)</span>
          <span class="award-score score-perfect">${perfectNames.length}명</span>
        </div>
        <div class="award-names">${perfectNames.length ? esc(perfectNames.join(', ')) : '<span class="muted">대상자 없음</span>'}</div>
      </div>
      <div class="award-card card-regular">
        <div class="award-card-head">
          <span class="award-title">출석 정근 (허용 결석 ${cfg.regular_max_absent}↓)</span>
          <span class="award-score score-regular">${regularNames.length}명</span>
        </div>
        <div class="award-names">${regularNames.length ? esc(regularNames.join(', ')) : '<span class="muted">대상자 없음</span>'}</div>
      </div>
      <div class="award-card card-mem">
        <div class="award-card-head">
          <span class="award-title">최다 암송</span>
          <span class="award-score score-mem">${topMem.value}회</span>
        </div>
        <div class="award-names">${topMem.names.length ? esc(topMem.names.join(', ')) : '<span class="muted">기록 없음</span>'}</div>
      </div>
      <div class="award-card card-chamvit">
        <div class="award-card-head">
          <span class="award-title">최다 참빛</span>
          <span class="award-score score-chamvit">${topChamvit.value}회</span>
        </div>
        <div class="award-names">${topChamvit.names.length ? esc(topChamvit.names.join(', ')) : '<span class="muted">기록 없음</span>'}</div>
      </div>
    `;
    }

    const filtered = rows.filter((m) => {
        if (!state.personalShowInactive && (!m.active || m.group_status !== '활동')) return false;
        if (state.personalDivision !== '전체' && m.division !== state.personalDivision) return false;
        if (state.personalClassId !== '전체' && m.class_id !== state.personalClassId) return false;
        if (!matchesKoreanQuery(m.name, state.personalSearch)) return false;
        return true;
    });

    const sorted = sortPersonalRows(filtered, state.personalSort || 'award_tier');
    lastPersonalRows = sorted;

    const listEl = document.getElementById('personalStatsList');
    if (!listEl) return;

    if (sorted.length === 0) {
        listEl.innerHTML = '<div class="muted">조건에 맞는 학생이 없습니다.</div>';
        return;
    }

    const headerHtml = `
    <div class="pstat-header">
      <span>순위</span>
      <span class="pstat-col-name">이름 · 분반 · 시상 (클릭 시 이력)</span>
      <span>정시</span>
      <span>지각</span>
      <span>출석합</span>
      <span>결석</span>
      <span>암송</span>
      <span>참빛</span>
      <span style="text-align:right;">출석률</span>
    </div>
  `;

    const rowsHtml = sorted.map((m, idx) => {
        const rank = idx + 1;
        const cInfo = getEffectiveClassInfo(m.class_id);
        const rateStr = `${(m.rate * 100).toFixed(1)}%`;

        let awardTagHtml = '';
        if (m.award_tier === 'perfect') {
            awardTagHtml = '<span class="tag tag-award-perfect">개근</span>';
        } else if (m.award_tier === 'regular') {
            awardTagHtml = '<span class="tag tag-award-regular">정근</span>';
        } else if (m.award_tier === 'midyear') {
            const md = String(m.joined_at || '').slice(5).replace('-', '.');
            awardTagHtml = `<span class="tag tag-award-midyear">중도등록(${esc(md)})</span>`;
        }

        const streakTagHtml = m.recent_streak >= 2
            ? `<span class="tag tag-streak-warn">${m.recent_streak}주 연속 결석</span>`
            : '';

        const midRateHtml = m.is_midyear
            ? `<span class="pstat-midyear-rate">등록후 ${(m.since_rate * 100).toFixed(1)}% (${m.since_site}/${m.since_total})</span>`
            : '<span class="pstat-history-cue">이력 ▸</span>';

        return `
      <div class="pstat-row is-clickable ${m.active ? '' : 'is-inactive'}" data-member-id="${esc(m.member_id)}" role="button" tabindex="0">
        <div class="pstat-top-mobile">
          <span class="pstat-rank ${rank <= 3 ? 'rank-top' : ''}">${rank}</span>
          <div class="pstat-identity">
            <strong>${esc(m.name)}</strong>
            <span class="tag ${getClassTagClass(m.class_id)}">${esc(cInfo ? cInfo.name : m.class_id)}</span>
            ${m.grade ? `<span class="tag">${esc(m.grade)}</span>` : ''}
            ${awardTagHtml}
            ${streakTagHtml}
            ${m.group_status !== '활동' ? `<span class="tag tag-sub">${esc(m.group_status)}</span>` : ''}
          </div>
          <div class="pstat-rate-wrap">
            <span class="pstat-rate">${rateStr}</span>
            ${midRateHtml}
          </div>
        </div>
        <div class="pstat-metrics">
          <div class="pstat-metric c-ontime"><span class="pstat-metric-label">정시</span>${m.on_time}</div>
          <div class="pstat-metric c-late"><span class="pstat-metric-label">지각</span>${m.late}</div>
          <div class="pstat-metric c-site"><span class="pstat-metric-label">출석합</span>${m.site}</div>
          <div class="pstat-metric c-absent"><span class="pstat-metric-label">결석</span>${m.display_absent}</div>
          <div class="pstat-metric c-mem"><span class="pstat-metric-label">암송</span>${m.mem}</div>
          <div class="pstat-metric c-chamvit"><span class="pstat-metric-label">참빛</span>${m.chamvit}</div>
        </div>
      </div>
    `;
    }).join('');

    listEl.innerHTML = headerHtml + rowsHtml;
}

/* ============================================================================
 * D. 개인별 출결 타임라인 모달 (아이디어 A — 모바일·PC 공용)
 * ========================================================================== */
function openStudentHistoryModal(memberId, focusDate = '') {
    if (!memberId) return;
    historyModalMemberId = memberId;
    historyModalFocusDate = focusDate || '';
    historyModalFilter = 'all';

    if (focusDate) {
        const ses = (state.sessions || []).find((s) => s.session_id === focusDate);
        historyModalIncludeBreak = Boolean(ses && !ses.count_in_rate);
    } else {
        historyModalIncludeBreak = false;
    }

    const breakChk = document.getElementById('historyIncludeBreakToggle');
    if (breakChk) breakChk.checked = historyModalIncludeBreak;

    renderStudentHistoryModal();

    const modal = document.getElementById('studentHistoryModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.setAttribute('aria-hidden', 'false');
    }

    if (historyModalFocusDate) {
        requestAnimationFrame(() => {
            const targetEl = document.querySelector(`#historyTimelineList .ht-row[data-date="${historyModalFocusDate}"]`);
            if (targetEl) targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
    }
}

function closeStudentHistoryModal() {
    historyModalMemberId = null;
    historyModalFocusDate = '';
    const modal = document.getElementById('studentHistoryModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
    }
}

function buildStudentTimelineData(member) {
    const cfg = getActiveAwardConfig();
    const { byMember } = buildCompactLogIndex();
    const mLogs = byMember[member.member_id] || {};
    const joinedAt = member.joined_at || CONFIG.REGIME_START_DATE;

    const regularSessions = getRealizedSessions({ includeNonRegular: false, cutoffDate: cfg.cutoff_date });
    const displaySessions = getRealizedSessions({ includeNonRegular: historyModalIncludeBreak, cutoffDate: cfg.cutoff_date });

    let onTime = 0;
    let late = 0;
    let absent = 0;
    let mem = 0;
    let chamvit = 0;

    regularSessions.forEach((s) => {
        if (s.session_id < joinedAt) return;
        const log = mLogs[s.session_id];
        if (log && log.status === '출석') onTime++;
        else if (log && log.status === '지각') late++;
        else if ((log && log.status === '결석') || (!log && s.finalized_at)) absent++;

        if (log && log.mem) mem++;
        if (log && log.chamvit) chamvit++;
    });

    const streak = computeRecentAbsentStreak(member, regularSessions, byMember);

    const entries = [...displaySessions].reverse().map((s) => {
        const log = mLogs[s.session_id] || null;
        const beforeJoin = s.session_id < joinedAt;
        let status = log?.status || '';
        if (!status && s.count_in_rate && s.finalized_at && !beforeJoin) {
            status = '결석';
        }
        return {
            session_id: s.session_id,
            day_ko: getDayOfWeekKo(s.session_id),
            session_type: s.session_type || '정규',
            count_in_rate: Boolean(s.count_in_rate),
            event_note: s.event_note || '',
            finalized_at: s.finalized_at || '',
            before_join: beforeJoin,
            status,
            mem: Boolean(log?.mem),
            chamvit: Boolean(log?.chamvit),
            reasonLabel: log?.reasonLabel || '',
            reasonDetail: log?.reasonDetail || ''
        };
    });

    return {
        cfg,
        streak,
        summary: { site: onTime + late, onTime, late, absent, mem, chamvit },
        entries
    };
}

function renderStudentHistoryModal() {
    const member = (state.members || []).find((m) => m.member_id === historyModalMemberId);
    if (!member) return;

    const cInfo = getEffectiveClassInfo(member.class_id);
    const { streak, summary, entries } = buildStudentTimelineData(member);

    const titleEl = document.getElementById('historyModalTitle');
    if (titleEl) titleEl.textContent = `${member.name} 출결 타임라인`;

    const metaEl = document.getElementById('historyModalMeta');
    if (metaEl) {
        metaEl.innerHTML = `
      <span class="tag ${getClassTagClass(member.class_id)}">${esc(cInfo ? cInfo.name : member.class_id)}</span>
      ${member.grade ? `<span class="tag">${esc(member.grade)}</span>` : ''}
      <span class="tag">등록 ${esc(member.joined_at || CONFIG.REGIME_START_DATE)}</span>
      ${member.group_status !== '활동' ? `<span class="tag tag-sub">${esc(member.group_status)}</span>` : ''}
    `;
    }

    const streakEl = document.getElementById('historyStreakAlert');
    if (streakEl) {
        if (streak >= 2) {
            streakEl.classList.remove('hidden');
            streakEl.innerHTML = `<strong>심방 필요 알림:</strong> 최근 <strong>${streak}주 연속 결석</strong> 중입니다. 담당 분반 선생님(${esc(formatTeacherShort(cInfo?.teacher_name))}) 확인을 권장합니다.`;
        } else {
            streakEl.classList.add('hidden');
        }
    }

    const stripEl = document.getElementById('historySummaryStrip');
    if (stripEl) {
        stripEl.innerHTML = `
      <div class="history-kpi k-site"><span>출석합</span><strong>${summary.site}</strong></div>
      <div class="history-kpi k-ontime"><span>정시</span><strong>${summary.onTime}</strong></div>
      <div class="history-kpi k-late"><span>지각</span><strong>${summary.late}</strong></div>
      <div class="history-kpi k-absent"><span>결석</span><strong>${summary.absent}</strong></div>
      <div class="history-kpi k-mem"><span>암송</span><strong>${summary.mem}</strong></div>
      <div class="history-kpi k-chamvit"><span>참빛</span><strong>${summary.chamvit}</strong></div>
    `;
    }

    document.querySelectorAll('#historyFilterGroup .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.hfilter === historyModalFilter);
    });

    const filteredEntries = entries.filter((e) => {
        if (e.before_join && !e.status) return false;
        if (historyModalFilter === 'issues') {
            return e.status === '결석' || e.status === '지각';
        }
        return true;
    });

    const listEl = document.getElementById('historyTimelineList');
    if (!listEl) return;

    if (filteredEntries.length === 0) {
        listEl.innerHTML = '<div class="muted" style="padding:12px 4px;">표시할 출결 기록이 없습니다.</div>';
        return;
    }

    listEl.innerHTML = filteredEntries.map((e) => {
        const dateDot = e.session_id.replace(/-/g, '.');
        const isFocused = historyModalFocusDate && e.session_id === historyModalFocusDate;
        const rowCls = e.status === '결석' ? 'is-absent' : (e.status === '지각' ? 'is-late' : '');

        let statusPillHtml = '<span class="ht-status-pill st-unmarked">미체크</span>';
        if (!e.count_in_rate && !e.status) {
            statusPillHtml = `<span class="ht-status-pill st-unmarked">${esc(e.session_type)}</span>`;
        } else if (e.status === '출석') {
            statusPillHtml = '<span class="ht-status-pill st-present">정시</span>';
        } else if (e.status === '지각') {
            statusPillHtml = '<span class="ht-status-pill st-late">지각</span>';
        } else if (e.status === '결석') {
            statusPillHtml = '<span class="ht-status-pill st-absent">결석</span>';
        }

        const reasonParts = [e.reasonLabel, e.reasonDetail].filter(Boolean);
        const noteLine = reasonParts.length
            ? `<div class="ht-reason-line">사유 · 메모: ${esc(reasonParts.join(' — '))}</div>`
            : (e.event_note ? `<div class="ht-reason-line">일정 비고: ${esc(e.event_note)}</div>` : '');

        return `
      <div class="ht-row ${rowCls} ${isFocused ? 'is-focused' : ''}" data-date="${esc(e.session_id)}">
        <div class="ht-row-top">
          <span class="ht-date">${esc(dateDot)} (${esc(e.day_ko)})${!e.count_in_rate ? ` · ${esc(e.session_type)}` : ''}</span>
          <div class="ht-badges">
            ${statusPillHtml}
            <span class="ht-act-pill ${e.mem ? 'on-mem' : ''}">암송 ${e.mem ? 'O' : 'X'}</span>
            <span class="ht-act-pill ${e.chamvit ? 'on-chamvit' : ''}">참빛 ${e.chamvit ? 'O' : 'X'}</span>
          </div>
        </div>
        ${noteLine}
      </div>
    `;
    }).join('');
}

function copyStudentHistoryText() {
    const member = (state.members || []).find((m) => m.member_id === historyModalMemberId);
    if (!member) return;

    const cInfo = getEffectiveClassInfo(member.class_id);
    const { streak, summary, entries } = buildStudentTimelineData(member);
    const lines = [
        `[${member.name} (${cInfo ? cInfo.name : member.class_id}${member.grade ? '/' + member.grade : ''}) 출결 이력]`,
        `누적: 출석 ${summary.site}회(정시 ${summary.onTime}·지각 ${summary.late}) / 결석 ${summary.absent}회 / 암송 ${summary.mem}회 / 참빛 ${summary.chamvit}회`
    ];
    if (streak >= 2) {
        lines.push(`※ 최근 ${streak}주 연속 결석 중`);
    }
    lines.push('');

    entries.forEach((e) => {
        if (e.before_join && !e.status) return;
        const st = e.status || (e.count_in_rate ? '미체크' : e.session_type);
        const reasonParts = [e.reasonLabel, e.reasonDetail].filter(Boolean);
        const reasonStr = reasonParts.length ? ` (${reasonParts.join(' - ')})` : '';
        lines.push(`- ${e.session_id.replace(/-/g, '.')}(${e.day_ko}): ${st}${reasonStr} | 암송 ${e.mem ? 'O' : 'X'} · 참빛 ${e.chamvit ? 'O' : 'X'}`);
    });

    copyText(lines.join('\n'), `${member.name} 학생 출결 이력이 복사되었습니다.`);
}

/* ============================================================================
 * E. 시상 집계 복사 · CSV · PNG 저장
 * ========================================================================== */
function getCurrentPeriodLabel() {
    const options = getPeriodOptionsForUnit(state.personalPeriodUnit || 'year');
    const found = options.find((o) => o.value === state.personalPeriodValue);
    return found ? found.label : String(state.personalPeriodValue || '2027');
}

function getTierKo(tier) {
    if (tier === 'perfect') return '개근';
    if (tier === 'regular') return '정근';
    if (tier === 'midyear') return '중도등록';
    return '-';
}

function copyPersonalStatsText() {
    if (!lastPersonalRows.length) {
        if (callbacks.onToast) callbacks.onToast('복사할 개인별 집계 데이터가 없습니다.');
        return;
    }
    const cfg = getActiveAwardConfig();
    const periodLabel = getCurrentPeriodLabel();
    const lines = [
        `[2027 중고등부 개인별 누적 · 시상 집계 | ${periodLabel}]`,
        `기준: ${formatAwardConfigSummary(cfg)} (정규 예배 ${lastPersonalTotalSessions}회)`,
        ''
    ];

    lastPersonalRows.forEach((m, i) => {
        const cInfo = getEffectiveClassInfo(m.class_id);
        const tierKo = getTierKo(m.award_tier);
        const rateTxt = m.is_midyear
            ? `전체 ${(m.rate * 100).toFixed(1)}% / 등록후 ${(m.since_rate * 100).toFixed(1)}%`
            : `${(m.rate * 100).toFixed(1)}%`;
        lines.push(
            `${i + 1}. ${m.name}(${cInfo ? cInfo.name : m.class_id}${m.grade ? '/' + m.grade : ''}) [${tierKo}] - 출석 ${m.site}회(정시 ${m.on_time}·지각 ${m.late}·결석 ${m.display_absent}) / 암송 ${m.mem}회 / 참빛 ${m.chamvit}회 (${rateTxt})`
        );
    });

    copyText(lines.join('\n'), '개인별 누적 시상 집계 텍스트가 복사되었습니다.');
}

function exportPersonalStatsCsv() {
    if (!lastPersonalRows.length) {
        if (callbacks.onToast) callbacks.onToast('내보낼 데이터가 없습니다.');
        return;
    }

    const headers = [
        '순위', 'ID', '이름', '부서', '분반', '학년', '상태', '등록일',
        '시상구분', '정시', '지각', '출석합', '결석', '암송', '참빛',
        '전체출석률(%)', '등록후출석률(%)'
    ];
    const csvRows = [headers.join(',')];

    lastPersonalRows.forEach((m, i) => {
        const cInfo = getEffectiveClassInfo(m.class_id);
        const cols = [
            i + 1,
            m.member_id,
            m.name,
            m.division,
            cInfo ? cInfo.name : m.class_id,
            m.grade || '',
            m.group_status,
            m.joined_at || '',
            getTierKo(m.award_tier),
            m.on_time,
            m.late,
            m.site,
            m.display_absent,
            m.mem,
            m.chamvit,
            (m.rate * 100).toFixed(1),
            m.is_midyear ? (m.since_rate * 100).toFixed(1) : ''
        ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
        csvRows.push(cols.join(','));
    });

    const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const periodSlug = `${state.personalPeriodUnit || 'year'}_${state.personalPeriodValue || '2027'}`;
    link.download = `중고등부_개인별시상집계_${periodSlug}.csv`;
    link.href = URL.createObjectURL(blob);
    link.click();
    URL.revokeObjectURL(link.href);

    if (callbacks.onToast) callbacks.onToast('개인별 시상 집계 CSV 파일이 저장되었습니다.');
}

async function copyText(text, successMsg) {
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

async function downloadReportPng() {
    if (typeof window.html2canvas === 'undefined') {
        if (callbacks.onToast) callbacks.onToast('이미지 캡처 라이브러리를 불러오지 못했습니다.');
        return;
    }

    const el = document.getElementById('reportCaptureArea');
    const prevTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const needTempLight = state.pngForceLight && prevTheme === 'dark';

    try {
        if (needTempLight) {
            document.documentElement.setAttribute('data-theme', 'light');
            renderAllCharts(state.report, { forceTheme: 'light', noAnim: true });
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        const bgColor = (needTempLight || prevTheme === 'light') ? '#ffffff' : '#101f27';
        const canvas = await window.html2canvas(el, {
            scale: 2,
            backgroundColor: bgColor,
            useCORS: true
        });
        const link = document.createElement('a');
        link.download = `${state.date}_중고등부_출석보고서.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        if (callbacks.onToast) callbacks.onToast('보고서 PNG 이미지가 저장되었습니다.');
    } finally {
        if (needTempLight) {
            document.documentElement.setAttribute('data-theme', prevTheme);
            renderAllCharts(state.report, { forceTheme: prevTheme, noAnim: true });
        }
    }
}