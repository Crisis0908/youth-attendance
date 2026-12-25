/**
 * 2027 중고등부 출석부 TAB 2: 주간 보고서 · 8반 현황판 · 4종 차트 · 연말 시상 집계 (v1.0.1)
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

function formatTeacherShort(name) {
    const clean = String(name || '').trim();
    if (!clean) return '-';
    if (clean.endsWith('t') || clean.endsWith('T')) return clean;
    return `${clean}t`;
}

// 백엔드 Code.gs 재배포 전에도 카톡 보고서 문구에 '암송'과 'OOO t'가 즉시 반영되도록 보정
function normalizeReportText(rawText) {
    let out = String(rawText || '').replace(/■\s*말씀\s*암송/g, '■ 암송');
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
 * Chart.js 팔레트 & 수치 라벨 플러그인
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
    const h = 16;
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
    ctx.lineWidth = 1.2;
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
        const { ctx } = chart;
        const textColor = pluginOptions?.textColor || '#0f172a';
        const mutedColor = pluginOptions?.mutedColor || '#64748b';
        const surfaceBg = pluginOptions?.surfaceBg || '#ffffff';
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
                if (val <= 0) return;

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
                    ctx.fillText(String(val), el.x, el.y - 9);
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

        Object.values(lineLabelsByIdx).forEach((items) => {
            items.sort((a, b) => a.y - b.y);
            const placedY = [];
            items.forEach((item, idx) => {
                let cy = idx === 0 ? item.y - 14 : item.y + 15;
                if (totalLabelY[item.i] !== undefined && Math.abs(cy - totalLabelY[item.i]) < 16) {
                    cy = item.y + 15;
                }
                placedY.forEach((py) => {
                    if (Math.abs(cy - py) < 17) {
                        cy = py + 18;
                    }
                });
                placedY.push(cy);
                drawRoundedPill(ctx, item.x, cy, String(item.val), surfaceBg, item.color, item.color);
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

    document.getElementById('reportSubTabBar')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.subtab-btn');
        if (!btn) return;
        state.reportSubTab = btn.dataset.subtab || 'weekly';
        renderReportView();
    });

    document.getElementById('reportDateSelect')?.addEventListener('change', (e) => {
        if (e.target.value && callbacks.onDateChange) {
            callbacks.onDateChange(e.target.value);
        }
    });

    document.getElementById('trendRangeSelect')?.addEventListener('change', (e) => {
        state.trendRange = Number(e.target.value) || 0;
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

    // 마스터 전용 시상 기준 실시간 미리보기 입력 이벤트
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
}

/* ============================================================================
 * 메인 렌더 진입점
 * ========================================================================== */
export function renderReportView(opts = {}) {
    const activeSub = state.reportSubTab || 'weekly';
    document.querySelectorAll('#reportSubTabBar .subtab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.subtab === activeSub);
    });
    document.getElementById('reportPanelWeekly')?.classList.toggle('hidden', activeSub !== 'weekly');
    document.getElementById('reportPanelPersonal')?.classList.toggle('hidden', activeSub !== 'personal');

    renderWeeklyPanel(opts);
    renderPersonalStatsView();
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
 * 4종 Chart.js 렌더링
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
                legend: { position: 'bottom', labels: { color: pal.text, padding: 14 } },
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
                legend: { position: 'bottom', labels: { color: pal.text, padding: 12 } },
                valueLabelPlugin: { textColor: pal.text, surfaceBg: pal.surfaceBg }
            }
        }
    });
}

function renderTrendChart(opts = {}) {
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

    const maxVal = Math.max(
        ...list.map((s) => Math.max((s.middle_cnt || 0) + (s.high_cnt || 0), s.memorization_cnt || 0, s.chamvit_cnt || 0)),
        1
    );
    const suggestedMax = Math.ceil(maxVal * 1.28) + 1;

    charts.trend = new window.Chart(ctx, {
        type: 'bar',
        plugins: [valueLabelPlugin],
        data: {
            labels,
            datasets: [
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
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: opts.noAnim ? false : { duration: 220 },
            layout: { padding: { top: 26, bottom: 4 } },
            scales: {
                x: { stacked: true, ticks: { color: pal.text }, grid: { display: false } },
                y: {
                    stacked: true,
                    beginAtZero: true,
                    suggestedMax,
                    ticks: { precision: 0, color: pal.muted },
                    grid: { color: pal.grid }
                }
            },
            plugins: {
                legend: { position: 'bottom', labels: { color: pal.text, padding: 12 } },
                valueLabelPlugin: {
                    textColor: pal.text,
                    surfaceBg: pal.surfaceBg,
                    showStackTotal: true
                }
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
 * B. 개인별 누적 · 연말 시상 집계 엔진 (개근 · 정근 · 암송 · 참빛 · 중도등록)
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

    const loggedSessionIds = new Set();
    (state.allLogsCompact || []).forEach((item) => {
        if (item && item[0]) loggedSessionIds.add(item[0]);
    });

    const matchedSessions = (state.sessions || []).filter((s) => {
        const sid = s.session_id;
        if (!sid || sid < CONFIG.REGIME_START_DATE || sid > cutoffDate) return false;
        if (!s.count_in_rate) return false;
        if (!s.finalized_at && !loggedSessionIds.has(sid)) return false;

        if (unit === 'year') return sid.slice(0, 4) === val;
        if (unit === 'quarter') return getQuarter(sid) === val;
        return sid.slice(0, 7) === val;
    }).sort((a, b) => a.session_id.localeCompare(b.session_id));

    const validSessionIds = new Set(matchedSessions.map((s) => s.session_id));
    const validDatesList = matchedSessions.map((s) => s.session_id);
    const totalSessions = validDatesList.length;
    const firstSessionDate = totalSessions > 0 ? validDatesList[0] : getPeriodStartFallback(unit, val);

    const memberMap = {};
    (state.members || []).forEach((m) => { memberMap[m.member_id] = m; });

    const bucket = {};
    (state.allLogsCompact || []).forEach((item) => {
        const [sid, mid, status, memFlag, chamvitFlag] = item;
        if (!validSessionIds.has(sid)) return;

        if (!bucket[mid]) {
            bucket[mid] = {
                on_time: 0,
                late: 0,
                logged_absent: 0,
                mem: 0,
                chamvit: 0,
                since_site: 0
            };
        }

        const b = bucket[mid];
        if (status === '출석') b.on_time++;
        else if (status === '지각') b.late++;
        else if (status === '결석') b.logged_absent++;

        if (memFlag === 1 || memFlag === true) b.mem++;
        if (chamvitFlag === 1 || chamvitFlag === true) b.chamvit++;

        const m = memberMap[mid];
        const joinedAt = (m && m.joined_at) || CONFIG.REGIME_START_DATE;
        if ((status === '출석' || status === '지각') && sid >= joinedAt) {
            b.since_site++;
        }
    });

    const rows = (state.members || []).map((m) => {
        const c = bucket[m.member_id] || {
            on_time: 0,
            late: 0,
            logged_absent: 0,
            mem: 0,
            chamvit: 0,
            since_site: 0
        };
        const site = c.on_time + c.late;
        const joinedAt = m.joined_at || CONFIG.REGIME_START_DATE;
        const isMidYear = joinedAt > firstSessionDate;

        const sinceTotal = validDatesList.filter((d) => d >= joinedAt).length;
        const sinceSite = Math.min(c.since_site, sinceTotal);
        const sinceAbsent = Math.max(0, sinceTotal - sinceSite);
        const sinceRate = sinceTotal > 0 ? sinceSite / sinceTotal : 0;

        const effAbsent = Math.max(0, totalSessions - site);
        const rate = totalSessions > 0 ? site / totalSessions : 0;

        const baseRow = {
            ...m,
            on_time: c.on_time,
            late: c.late,
            site,
            logged_absent: c.logged_absent,
            eff_absent: effAbsent,
            display_absent: isMidYear ? sinceAbsent : effAbsent,
            mem: c.mem,
            chamvit: c.chamvit,
            rate,
            is_midyear: isMidYear,
            since_total: sinceTotal,
            since_site: sinceSite,
            since_rate: sinceRate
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
        infoEl.textContent = `${periodLabel} (~${cfg.cutoff_date}) · 정규 예배 ${totalSessions}회 기준 · 중도 등록 학생은 등록일 이후 출석률 별도 참고`;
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
      <span class="pstat-col-name">이름 · 분반 · 시상</span>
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

        const midRateHtml = m.is_midyear
            ? `<span class="pstat-midyear-rate">등록후 ${(m.since_rate * 100).toFixed(1)}% (${m.since_site}/${m.since_total})</span>`
            : '';

        return `
      <div class="pstat-row ${m.active ? '' : 'is-inactive'}">
        <div class="pstat-top-mobile">
          <span class="pstat-rank ${rank <= 3 ? 'rank-top' : ''}">${rank}</span>
          <div class="pstat-identity">
            <strong>${esc(m.name)}</strong>
            <span class="tag ${getClassTagClass(m.class_id)}">${esc(cInfo ? cInfo.name : m.class_id)}</span>
            ${m.grade ? `<span class="tag">${esc(m.grade)}</span>` : ''}
            ${awardTagHtml}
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

/* ============================================================================
 * C. 공통 유틸 (클립보드 복사 · PNG 캡처 저장)
 * ========================================================================== */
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