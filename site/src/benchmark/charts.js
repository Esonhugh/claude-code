// Interactive benchmark charts. Data: window.BENCH (charts-data.json, inlined by build.ts).
// Colors come from CSS tokens (--viz-*) so light/dark and the theme toggle apply.
(function () {
  var D = window.BENCH;
  if (!D) return;
  var NS = 'http://www.w3.org/2000/svg';
  var root = document.documentElement;
  var lang = function () { var l = root.getAttribute('data-lang'); return l === 'zh' || l === 'hans' ? l : 'en'; };
  var T = {
    en: { claude: 'Claude model (claude-sonnet-5-5)', chatgpt: 'ChatGPT model (gpt-6.1-sol)', hit: 'cache hit', range: 'single-run range', tokens: 'tokens / task', cost: '$ / task', runs: 'runs', time: 'time', single: 'Single agent', sub: '3 subagents', teams: 'Agent Teams, 3 members', vsSingle: 'vs single agent', notTeam: 'official did not actually form a team in -p; reference only', round: 'Turn', idle: 'idle before', min: 'min', total: 'total over 2.7 h', first: 'first request hit', tui: 'total tokens, 6 turns', pass: 'pass rate', orig: 'original', pert: 'perturbed', ver: 'version', effort: 'effort', dur: 'avg time', tb2: 'Terminal-Bench 2.0', swebenchpro: 'SWE-bench Pro', spread: 'SpreadsheetBench', passed: 'passed', ofRuns: 'runs', turn: '' },
    zh: { claude: 'Claude 模型（claude-sonnet-5-5）', chatgpt: 'ChatGPT 模型（gpt-6.1-sol）', hit: '命中率', range: '單次範圍', tokens: 'token / 任務', cost: '$ / 任務', runs: '次', time: '用時', single: '單代理', sub: '3 個 subagent', teams: 'Agent Teams 3 人', vsSingle: '相對單代理', notTeam: '官方在 -p 下沒有真正組隊，僅供參考', round: '第', idle: '之前閒置', min: '分鐘', total: '2.7 小時總量', first: '第一個請求命中率', tui: '6 輪總 token', pass: '通過率', orig: '原版', pert: '擾動版', ver: '版本', effort: 'effort', dur: '平均用時', tb2: 'Terminal-Bench 2.0', swebenchpro: 'SWE-bench Pro', spread: 'SpreadsheetBench', passed: '通過', ofRuns: '次', turn: '輪' },
    hans: { claude: 'Claude 模型（claude-sonnet-5-5）', chatgpt: 'ChatGPT 模型（gpt-6.1-sol）', hit: '命中率', range: '单次范围', tokens: 'token / 任务', cost: '$ / 任务', runs: '次', time: '用时', single: '单代理', sub: '3 个 subagent', teams: 'Agent Teams 3 人', vsSingle: '相对单代理', notTeam: '官方在 -p 下没有真正组队，仅供参考', round: '第', idle: '之前闲置', min: '分钟', total: '2.7 小时总量', first: '第一个请求命中率', tui: '6 轮总 token', pass: '通过率', orig: '原版', pert: '扰动版', ver: '版本', effort: 'effort', dur: '平均用时', tb2: 'Terminal-Bench 2.0', swebenchpro: 'SWE-bench Pro', spread: 'SpreadsheetBench', passed: '通过', ofRuns: '次', turn: '轮' },
  };
  var t = function (k) { return T[lang()][k]; };
  var name = function (cli) { return D.clis[cli][lang()]; };
  var ours = function (cli) { return !!D.clis[cli].ours; };
  var css = function (v) { return getComputedStyle(root).getPropertyValue(v).trim(); };

  function el(tag, attrs, parent) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function label(parent, x, y, text, opts) {
    opts = opts || {};
    var attrs = { x: x, y: y, fill: opts.fill || 'var(--viz-ink2)', 'font-size': opts.size || 12, 'text-anchor': opts.anchor || 'start', 'font-weight': opts.weight || 400, 'dominant-baseline': 'middle' };
    if (opts.halo) {
      attrs.stroke = 'var(--viz-surface)';
      attrs['stroke-width'] = 4;
      attrs['paint-order'] = 'stroke';
      attrs['stroke-linejoin'] = 'round';
    }
    if (opts.noPointer) attrs['pointer-events'] = 'none';
    var n = el('text', attrs, parent);
    n.textContent = text;
    return n;
  }
  function measureMaxW(svg, items) {
    var maxW = 0;
    items.forEach(function (it) {
      var n = label(svg, -9999, -9999, it.text, { size: it.size, weight: it.weight });
      var w = 0;
      try { w = n.getComputedTextLength(); } catch (e) {}
      n.remove();
      if (w > maxW) maxW = w;
    });
    return maxW;
  }

  // One tooltip per card; rows are [value, label] pairs, value first.
  function tooltip(card) {
    var tip = card.querySelector('.viz-tip');
    if (!tip) { tip = document.createElement('div'); tip.className = 'viz-tip'; tip.hidden = true; card.appendChild(tip); }
    return {
      show: function (evt, title, rows) {
        tip.textContent = '';
        var h = document.createElement('div'); h.className = 'viz-tip-title'; h.textContent = title; tip.appendChild(h);
        rows.forEach(function (r) {
          var row = document.createElement('div');
          var b = document.createElement('b'); b.textContent = r[0];
          var s = document.createElement('span'); s.textContent = ' ' + r[1];
          row.appendChild(b); row.appendChild(s); tip.appendChild(row);
        });
        tip.hidden = false;
        var box = card.getBoundingClientRect();
        var hasPtr = typeof evt.clientX === 'number' && typeof evt.clientY === 'number';
        var anchorX, anchorY;
        if (hasPtr) {
          anchorX = evt.clientX;
          anchorY = evt.clientY;
        } else if (evt.currentTarget && evt.currentTarget.getBoundingClientRect) {
          var tr = evt.currentTarget.getBoundingClientRect();
          anchorX = Math.min(tr.left + tr.width / 2, box.right - 20);
          anchorY = tr.top + tr.height / 2;
        } else {
          anchorX = box.left + box.width / 2;
          anchorY = box.top + 40;
        }
        var x = anchorX - box.left + 14;
        var y = anchorY - box.top + 14;
        if (x + tip.offsetWidth > box.width - 8) x = anchorX - box.left - tip.offsetWidth - 14;
        x = Math.max(8, Math.min(x, Math.max(8, box.width - tip.offsetWidth - 8)));
        if (y + tip.offsetHeight > box.height - 8) y = anchorY - box.top - tip.offsetHeight - 14;
        y = Math.max(8, Math.min(y, Math.max(8, box.height - tip.offsetHeight - 8)));
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
      },
      hide: function () { tip.hidden = true; },
    };
  }
  function hover(node, card, title, rows) {
    var tip = tooltip(card);
    node.setAttribute('tabindex', '0');
    node.setAttribute('class', (node.getAttribute('class') || '') + ' viz-hit');
    var show = function (e) { tip.show(e, typeof title === 'function' ? title() : title, rows()); };
    node.addEventListener('pointermove', show);
    node.addEventListener('focus', show);
    node.addEventListener('pointerleave', tip.hide);
    node.addEventListener('blur', tip.hide);
  }
  function svgFor(id, height) {
    var card = document.getElementById(id);
    var box = card.querySelector('.viz-plot');
    box.textContent = '';
    var w = Math.max(box.clientWidth, 320);
    var svg = el('svg', { width: w, height: height, viewBox: '0 0 ' + w + ' ' + height, role: 'img' }, box);
    return { card: card, svg: svg, w: w };
  }
  function resizeSvg(c, w) {
    c.w = w;
    c.svg.setAttribute('width', w);
    c.svg.setAttribute('viewBox', '0 0 ' + w + ' ' + c.svg.getAttribute('height'));
  }
  var narrow = function (w) { return w < 560; };

  // A. Overall hit rate: mean dot + single-run range, grouped by model side.
  function overall() {
    var groups = ['claude', 'chatgpt'].map(function (side) {
      return { side: side, rows: D.overall.filter(function (r) { return D.clis[r.cli].side === side; }).sort(function (a, b) { return b.hit - a.hit; }) };
    });
    var stack = narrow(document.getElementById('viz-overall').querySelector('.viz-plot').clientWidth);
    var rowH = stack ? 40 : 30, head = 26, gap = 14;
    var h = 30 + groups.reduce(function (s, g) { return s + head + g.rows.length * rowH + gap; }, 0);
    var c = svgFor('viz-overall', h);
    var labelSize = narrow(c.w) ? 11 : 12.5;
    var x0 = stack ? 16 : Math.max(210, Math.ceil(measureMaxW(c.svg, D.overall.map(function (r) {
      return { text: name(r.cli), size: labelSize, weight: ours(r.cli) ? 600 : 400 };
    }))) + 14);
    var x1 = c.w - 16, lo = 30, hi = 100;
    var sx = function (v) { return x0 + (v - lo) / (hi - lo) * (x1 - x0); };
    var y = 8;
    // Draw gridlines only across each group's data-row band so they never cut through group headers.
    var bands = [];
    var gy = y;
    groups.forEach(function (g) {
      bands.push([gy + head, gy + head + g.rows.length * rowH]);
      gy += head + g.rows.length * rowH + gap;
    });
    for (var v = lo; v <= hi; v += 10) {
      bands.forEach(function (b) { el('line', { x1: sx(v), x2: sx(v), y1: b[0], y2: b[1], stroke: 'var(--viz-grid)' }, c.svg); });
      label(c.svg, sx(v), h - 10, v + '%', { anchor: 'middle', size: 11, fill: 'var(--viz-muted)' });
    }
    groups.forEach(function (g) {
      label(c.svg, 0, y + 12, t(g.side), { weight: 600, size: 12, fill: 'var(--viz-ink2)' });
      y += head;
      g.rows.forEach(function (r) {
        var cy = stack ? y + 28 : y + rowH / 2, col = ours(r.cli) ? 'var(--viz-1)' : 'var(--viz-other)';
        label(c.svg, 2, stack ? y + 10 : cy, name(r.cli), { fill: ours(r.cli) ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: ours(r.cli) ? 600 : 400, size: labelSize, halo: stack });
        el('line', { x1: sx(r.min), x2: sx(r.max), y1: cy, y2: cy, stroke: col, 'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.6 }, c.svg);
        el('circle', { cx: sx(r.hit), cy: cy, r: 6, fill: col, stroke: 'var(--viz-surface)', 'stroke-width': 2 }, c.svg);
        var hit = el('rect', { x: 0, y: y, width: c.w, height: rowH, fill: 'transparent' }, c.svg);
        hover(hit, c.card, function () { return name(r.cli); }, function () {
          return [[r.hit.toFixed(1) + '%', t('hit')], [r.min + '–' + r.max + '%', t('range')], [r.tokens.toFixed(1) + 'k', t('tokens')], ['$' + r.cost.toFixed(3), t('cost')], [String(r.n), t('runs')]];
        });
        y += rowH;
      });
      y += gap;
    });
  }

  // Sequential blue ramp (steps 100–700), value 0..1 -> step.
  var RAMP = ['--seq-100', '--seq-200', '--seq-300', '--seq-400', '--seq-500', '--seq-600', '--seq-700'];
  function ramp(v) { return 'var(' + RAMP[Math.max(0, Math.min(RAMP.length - 1, Math.floor(v * RAMP.length)))] + ')'; }
  function inkOn(v) { return v >= 3 / 7 ? '#ffffff' : '#0b0b0b'; }

  function heatmap(id, cols, rows, opts) {
    var cellH = 30, top = 44;
    var h = top + rows.length * cellH + 8;
    var card = document.getElementById(id);
    var box = card.querySelector('.viz-plot');
    var availW = box.clientWidth || 600;
    box.textContent = '';
    var svg = el('svg', { width: availW, height: h, viewBox: '0 0 ' + availW + ' ' + h, role: 'img' }, box);
    var labelSize = opts.labelSize || 12;
    var maxLabelW = measureMaxW(svg, rows.map(function (r) {
      return { text: r.label, size: labelSize, weight: r.strong ? 600 : 400 };
    }));
    var lw = Math.max(opts.labelW, Math.ceil(maxLabelW) + 12);
    var colLines = [];
    cols.forEach(function (cname) { String(cname).split('\n').forEach(function (ln) { colLines.push({ text: ln, size: 11, weight: 400 }); }); });
    var minColW = Math.max(opts.minColW || 60, Math.ceil(measureMaxW(svg, colLines)) + 12);
    var cw = Math.max(minColW, Math.floor((availW - lw) / cols.length));
    var w = lw + cw * cols.length;
    svg.setAttribute('width', w);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    cols.forEach(function (cname, j) {
      var lines = String(cname).split('\n');
      lines.forEach(function (ln, k) { label(svg, lw + j * cw + cw / 2, 14 + k * 14, ln, { anchor: 'middle', size: 11, fill: 'var(--viz-ink2)' }); });
    });
    rows.forEach(function (r, i) {
      var y = top + i * cellH;
      label(svg, 0, y + cellH / 2, r.label, { size: labelSize, fill: r.strong ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: r.strong ? 600 : 400 });
      r.values.forEach(function (v, j) {
        var norm = opts.norm(v);
        var rect = el('rect', { x: lw + j * cw + 1, y: y + 1, width: cw - 2, height: cellH - 2, rx: 4, fill: ramp(norm) }, svg);
        label(svg, lw + j * cw + cw / 2, y + cellH / 2, v + '%', { anchor: 'middle', size: 11.5, fill: inkOn(norm), weight: 500, noPointer: true });
        hover(rect, card, function () { return r.label + ' · ' + opts.colTitle(j); }, function () { return opts.tip(r, j); });
      });
    });
  }

  function tasks() {
    var cols = D.tasks.clis;
    var colNames = cols.map(function (c) { return D.clis[c][{ en: 'shortEn', zh: 'shortZh', hans: 'shortHans' }[lang()]]; });
    heatmap('viz-tasks', colNames, D.tasks.rows.map(function (r) {
      return { label: r[lang()], values: r.cells.map(function (c) { return c[0]; }), raw: r };
    }), {
      labelW: 128,
      norm: function (v) { return (v - 50) / 46; },
      colTitle: function (j) { return name(cols[j]); },
      tip: function (r, j) { var c = r.raw.cells[j]; return [[c[0] + '%', t('hit')], [c[1] + 'k', t('tokens')], [c[2] + 's', t('time')]]; },
    });
  }

  function idle() {
    var g = D.idle.gaps;
    var cols = g.map(function (m, i) { return (lang() === 'en' ? t('round') + ' ' + (i + 1) : t('round') + (i + 1) + ' ' + t('turn')) + '\n+' + m + ' ' + (lang() === 'en' ? 'min' : '分'); });
    heatmap('viz-idle', cols, D.idle.rows.map(function (r) {
      return { label: name(r.cli), values: r.first, strong: ours(r.cli), raw: r };
    }), {
      labelW: 190,
      norm: function (v) { return v / 100; },
      colTitle: function (j) { return (lang() === 'en' ? 'Turn ' + (j + 1) : '第 ' + (j + 1) + ' ' + t('turn')); },
      tip: function (r, j) { return [[r.raw.first[j] + '%', t('first')], [g[j] + ' ' + t('min'), t('idle')], [r.raw.tokens + 'k', t('total')], ['$' + r.raw.cost.toFixed(3), t('total')]]; },
    });
  }

  // D. Multi-agent: grouped horizontal bars, 3 modes in categorical slots 1–3.
  function multi() {
    var modes = ['single', 'sub', 'teams'];
    var barH = 12, rowGap = 18;
    var rows = D.multi;
    var lift = narrow(document.getElementById('viz-multi').querySelector('.viz-plot').clientWidth) ? 18 : 0;
    var h = 12 + rows.length * (modes.length * (barH + 2) + rowGap + lift) + 24;
    var c = svgFor('viz-multi', h);
    var stack = narrow(c.w), labelSize = stack ? 11.5 : 12.5;
    var x0 = stack ? 16 : Math.max(210, Math.ceil(measureMaxW(c.svg, rows.map(function (r) {
      return { text: name(r.cli), size: labelSize, weight: ours(r.cli) ? 600 : 400 };
    }))) + 14);
    var x1 = c.w - 44, max = 500;
    var sx = function (v) { return x0 + v / max * (x1 - x0); };
    for (var v = 0; v <= max; v += stack ? 250 : 100) {
      el('line', { x1: sx(v), x2: sx(v), y1: 4, y2: h - 22, stroke: 'var(--viz-grid)' }, c.svg);
      label(c.svg, sx(v), h - 10, v + 'k', { anchor: 'middle', size: 11, fill: 'var(--viz-muted)' });
    }
    var y = 8;
    rows.forEach(function (r) {
      var blockH = modes.length * (barH + 2);
      if (stack) { label(c.svg, 2, y + 6, name(r.cli), { fill: ours(r.cli) ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: ours(r.cli) ? 600 : 400, size: labelSize, halo: true }); y += lift; }
      else label(c.svg, 0, y + blockH / 2, name(r.cli), { fill: ours(r.cli) ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: ours(r.cli) ? 600 : 400, size: labelSize });
      modes.forEach(function (m, k) {
        var by = y + k * (barH + 2);
        if (r[m] == null) return;
        var bar = el('rect', { x: x0, y: by, width: Math.max(2, sx(r[m]) - x0), height: barH, rx: 3, fill: 'var(--viz-' + (k + 1) + ')', opacity: m === 'teams' && r.teamsNote ? 0.45 : 1 }, c.svg);
        label(c.svg, sx(r[m]) + 6, by + barH / 2, (r[m] / r.single).toFixed(1) + '×', { size: 11, fill: 'var(--viz-ink2)', halo: true });
        hover(bar, c.card, function () { return name(r.cli) + ' · ' + t(m); }, function () {
          var out = [[r[m].toFixed(1) + 'k', t('tokens')], [(r[m] / r.single).toFixed(1) + '×', t('vsSingle')]];
          if (m === 'teams' && r.teamsNote) out.push(['*', t('notTeam')]);
          return out;
        });
      });
      y += blockH + rowGap;
    });
    var legend = c.card.querySelector('.viz-legend');
    legend.textContent = '';
    modes.forEach(function (m, k) {
      var item = document.createElement('span');
      var sw = document.createElement('i'); sw.style.background = 'var(--viz-' + (k + 1) + ')';
      item.appendChild(sw); item.appendChild(document.createTextNode(t(m)));
      legend.appendChild(item);
    });
  }

  // E. TUI 6 turns: total tokens, one bar per CLI.
  function tui() {
    var rows = D.tui.slice().sort(function (a, b) { return a.tokens - b.tokens; });
    var stack = narrow(document.getElementById('viz-tui').querySelector('.viz-plot').clientWidth);
    var rowH = stack ? 40 : 26;
    var h = rows.length * rowH + 34;
    var c = svgFor('viz-tui', h);
    var labelSize = narrow(c.w) ? 11 : 12.5;
    var x0 = stack ? 16 : Math.max(210, Math.ceil(measureMaxW(c.svg, rows.map(function (r) {
      return { text: name(r.cli), size: labelSize, weight: ours(r.cli) ? 600 : 400 };
    }))) + 14);
    var x1 = c.w - 56, max = 700;
    var sx = function (v) { return x0 + v / max * (x1 - x0); };
    for (var v = 0; v <= max; v += stack ? 350 : 100) {
      el('line', { x1: sx(v), x2: sx(v), y1: 4, y2: h - 22, stroke: 'var(--viz-grid)' }, c.svg);
      label(c.svg, sx(v), h - 10, v + 'k', { anchor: 'middle', size: 11, fill: 'var(--viz-muted)' });
    }
    rows.forEach(function (r, i) {
      var y = 6 + i * rowH + (stack ? 14 : 0);
      label(c.svg, 2, stack ? y - 4 : y + rowH / 2 - 2, name(r.cli), { fill: ours(r.cli) ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: ours(r.cli) ? 600 : 400, size: labelSize, halo: stack });
      var bar = el('rect', { x: x0, y: y + 4, width: sx(r.tokens) - x0, height: 14, rx: 3, fill: ours(r.cli) ? 'var(--viz-1)' : 'var(--viz-other)' }, c.svg);
      label(c.svg, sx(r.tokens) + 6, y + 11, r.tokens.toFixed(1) + 'k', { size: 11, fill: 'var(--viz-ink2)', halo: true });
      hover(bar, c.card, function () { return name(r.cli); }, function () { return [[r.tokens.toFixed(1) + 'k', t('tui')], [r.hit.toFixed(1) + '%', t('hit')]]; });
    });
  }

  // F. Public benchmarks. P.cells: one row per CLI/account cell, pass rates in %.
  var P = D.public;
  var pname = function (c) { return c[lang()]; };
  var pshort = function (c) { var k = { en: 'shortEn', zh: 'shortZh', hans: 'shortHans' }[lang()]; return c[k] || c.short; };
  function pubRows(c) {
    return [[c.pass.toFixed(1) + '%', t('pass') + ' (n=' + c.n + ')'], [c.orig.toFixed(1) + '% / ' + c.pert.toFixed(1) + '%', t('orig') + ' / ' + t('pert')], ['$' + c.cost.toFixed(3), t('cost')], [c.tokens + 'k', t('tokens')], [c.hit.toFixed(1) + '%', t('hit')], [c.dur + 's', t('dur')], [c.version + ' · ' + c.effort, t('ver') + ' · ' + t('effort')]];
  }

  // Pass rate per cell: dot = all 120 runs, ticks = original and perturbed halves.
  function pubPass() {
    var groups = ['claude', 'chatgpt'].map(function (side) { return { side: side, rows: P.cells.filter(function (c) { return c.side === side; }) }; });
    var stack = narrow(document.getElementById('viz-pub-pass').querySelector('.viz-plot').clientWidth);
    var rowH = stack ? 40 : 28, head = 26, gap = 14;
    var h = 30 + groups.reduce(function (s, g) { return s + head + g.rows.length * rowH + gap; }, 0);
    var c = svgFor('viz-pub-pass', h);
    var labelSize = narrow(c.w) ? 11 : 12.5;
    var x0 = stack ? 16 : Math.max(220, Math.ceil(measureMaxW(c.svg, P.cells.map(function (r) {
      return { text: pname(r), size: labelSize, weight: r.ours ? 600 : 400 };
    }))) + 16);
    if (!stack && c.w - 48 - x0 < 240) resizeSvg(c, x0 + 240 + 48);
    var x1 = c.w - 48, lo = 30, hi = 80;
    var sx = function (v) { return x0 + (v - lo) / (hi - lo) * (x1 - x0); };
    var y = 8;
    var bands = [];
    var gy = y;
    groups.forEach(function (g) {
      bands.push([gy + head, gy + head + g.rows.length * rowH]);
      gy += head + g.rows.length * rowH + gap;
    });
    for (var v = lo; v <= hi; v += 10) {
      bands.forEach(function (b) { el('line', { x1: sx(v), x2: sx(v), y1: b[0], y2: b[1], stroke: 'var(--viz-grid)' }, c.svg); });
      label(c.svg, sx(v), h - 10, v + '%', { anchor: 'middle', size: 11, fill: 'var(--viz-muted)' });
    }
    groups.forEach(function (g) {
      label(c.svg, 0, y + 12, t(g.side), { weight: 600, size: 12, fill: 'var(--viz-ink2)' });
      y += head;
      g.rows.forEach(function (r) {
        var cy = stack ? y + 28 : y + rowH / 2, col = r.ours ? 'var(--viz-1)' : 'var(--viz-other)';
        label(c.svg, 2, stack ? y + 10 : cy, pname(r), { fill: r.ours ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: r.ours ? 600 : 400, size: labelSize, halo: stack });
        el('line', { x1: sx(Math.min(r.orig, r.pert)), x2: sx(Math.max(r.orig, r.pert)), y1: cy, y2: cy, stroke: col, 'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.6 }, c.svg);
        [r.orig, r.pert].forEach(function (v2) { el('line', { x1: sx(v2), x2: sx(v2), y1: cy - 5, y2: cy + 5, stroke: col, 'stroke-width': 2, opacity: 0.6 }, c.svg); });
        el('circle', { cx: sx(r.pass), cy: cy, r: 6, fill: col, stroke: 'var(--viz-surface)', 'stroke-width': 2 }, c.svg);
        label(c.svg, sx(Math.max(r.pass, r.orig, r.pert)) + 10, cy, r.pass.toFixed(1) + '%', { size: 11, fill: 'var(--viz-ink2)', halo: true });
        var hit = el('rect', { x: 0, y: y, width: c.w, height: rowH, fill: 'transparent' }, c.svg);
        hover(hit, c.card, function () { return pname(r) + ' · ' + t(r.side).split(/[（(]/)[0].trim(); }, function () { return pubRows(r); });
        y += rowH;
      });
      y += gap;
    });
  }

  // Pass rate against $/task; color = model side, our cells drawn with a ring.
  function pubScatter() {
    var c = svgFor('viz-pub-scatter', narrow(document.getElementById('viz-pub-scatter').querySelector('.viz-plot').clientWidth) ? 320 : 380);
    var h = +c.svg.getAttribute('height');
    var x0 = 44, x1 = c.w - 20, y0 = h - 38, y1 = 12, xlo = 0.05, xhi = 0.32, ylo = 40, yhi = 75;
    var sx = function (v) { return x0 + (v - xlo) / (xhi - xlo) * (x1 - x0); };
    var sy = function (v) { return y0 - (v - ylo) / (yhi - ylo) * (y0 - y1); };
    for (var v = ylo; v <= yhi; v += 5) {
      el('line', { x1: x0, x2: x1, y1: sy(v), y2: sy(v), stroke: 'var(--viz-grid)' }, c.svg);
      label(c.svg, x0 - 6, sy(v), v + '%', { anchor: 'end', size: 11, fill: 'var(--viz-muted)' });
    }
    var step = narrow(c.w) ? 0.1 : 0.05;
    for (var u = 0.05; u <= xhi + 1e-9; u += step) {
      el('line', { x1: sx(u), x2: sx(u), y1: y1, y2: y0, stroke: 'var(--viz-grid)' }, c.svg);
      label(c.svg, sx(u), y0 + 14, '$' + u.toFixed(2), { anchor: 'middle', size: 11, fill: 'var(--viz-muted)' });
    }
    label(c.svg, x1, y0 + 29, t('cost'), { anchor: 'end', size: 11, fill: 'var(--viz-muted)' });
    var color = function (r) { return r.side === 'claude' ? 'var(--viz-2)' : 'var(--viz-3)'; };
    var pts = P.cells.map(function (r) {
      var txt = pshort(r);
      var tw = measureMaxW(c.svg, [{ text: txt, size: 11, weight: r.ours ? 600 : 400 }]) || txt.length * 6.8;
      return { r: r, cx: sx(r.cost), cy: sy(r.pass), txt: txt, tw: tw };
    });
    // Draw all dots first, then labels, then hit targets sized to avoid swallowing adjacent dots.
    pts.forEach(function (p) {
      el('circle', { cx: p.cx, cy: p.cy, r: p.r.ours ? 7 : 6, fill: color(p.r), stroke: p.r.ours ? 'var(--viz-ink)' : 'var(--viz-surface)', 'stroke-width': 2 }, c.svg);
    });
    var boxes = pts.map(function (p) { return [p.cx - 8, p.cy - 8, p.cx + 8, p.cy + 8]; });
    var free = function (b) { return b[0] >= x0 && b[2] <= c.w - 4 && b[1] >= y1 && b[3] <= y0 && boxes.every(function (o) { return b[2] <= o[0] || b[0] >= o[2] || b[3] <= o[1] || b[1] >= o[3]; }); };
    pts.forEach(function (p) {
      if (!narrow(c.w) || p.r.ours) {
        var cx = p.cx, cy = p.cy, tw = p.tw;
        var spots = [[cx + 10, cy - 1, 'start', [cx + 9, cy - 8, cx + 11 + tw, cy + 6]], [cx - 10, cy - 1, 'end', [cx - 11 - tw, cy - 8, cx - 9, cy + 6]], [cx, cy + 17, 'middle', [cx - tw / 2, cy + 9, cx + tw / 2, cy + 23]], [cx, cy - 15, 'middle', [cx - tw / 2, cy - 23, cx + tw / 2, cy - 9]]];
        var s = spots.filter(function (q) { return free(q[3]); })[0] || spots[0];
        boxes.push(s[3]);
        label(c.svg, s[0], s[1], p.txt, { anchor: s[2], size: 11, fill: p.r.ours ? 'var(--viz-ink)' : 'var(--viz-ink2)', weight: p.r.ours ? 600 : 400, halo: true });
      }
    });
    pts.forEach(function (p, i) {
      var nn = Infinity;
      pts.forEach(function (q, j) {
        if (i === j) return;
        var d = Math.hypot(p.cx - q.cx, p.cy - q.cy);
        if (d < nn) nn = d;
      });
      var hr = Math.min(12, Math.max(5, Math.floor(nn / 2)));
      var hit = el('circle', { cx: p.cx, cy: p.cy, r: hr, fill: 'transparent' }, c.svg);
      hover(hit, c.card, function () { return pname(p.r) + ' · ' + (p.r.side === 'claude' ? 'Claude' : 'ChatGPT'); }, function () { return pubRows(p.r); });
    });
    var legend = c.card.querySelector('.viz-legend');
    legend.textContent = '';
    [['claude', 'var(--viz-2)'], ['chatgpt', 'var(--viz-3)']].forEach(function (p) {
      var item = document.createElement('span');
      var sw = document.createElement('i'); sw.style.background = p[1]; sw.style.borderRadius = '50%';
      item.appendChild(sw); item.appendChild(document.createTextNode(t(p[0])));
      legend.appendChild(item);
    });
  }

  // Passes per suite, each cell shaded by its pass rate.
  function pubSuites() {
    var keys = ['tb2', 'swebenchpro', 'spreadsheetbench-verified'];
    var small = narrow(document.getElementById('viz-pub-suites').querySelector('.viz-plot').clientWidth);
    var full = [t('tb2'), t('swebenchpro'), t('spread')];
    var cols = (small ? ['TB2', 'SWE-Pro', 'Sheet'] : full).map(function (x, j) { return x + '\n(' + [48, 48, 24][j] + ')'; });
    heatmap('viz-pub-suites', cols, P.cells.map(function (r) {
      return { label: (small ? pshort(r) : pname(r)) + (r.side === 'claude' ? ' · Claude' : ' · ChatGPT'), strong: r.ours, values: keys.map(function (k) { return Math.round(r.suites[k].pass / r.suites[k].n * 100); }), raw: r };
    }), {
      labelW: small ? 128 : 230,
      labelSize: small ? 11 : 12,
      minColW: small ? 56 : 112,
      norm: function (v) { return v / 100; },
      colTitle: function (j) { return full[j]; },
      tip: function (r, j) { var x = r.raw.suites[keys[j]]; return [[x.pass + ' / ' + x.n, t('passed')], ['$' + x.cost.toFixed(3), t('cost')]]; },
    });
  }

  function renderAll() {
    document.querySelectorAll('.viz-tip').forEach(function (tip) { tip.hidden = true; });
    overall(); tasks(); idle(); multi(); tui();
    if (P) { pubPass(); pubScatter(); pubSuites(); }
  }
  renderAll();
  new MutationObserver(renderAll).observe(root, { attributes: true, attributeFilter: ['data-lang', 'data-theme'] });
  var timer;
  window.addEventListener('resize', function () { clearTimeout(timer); timer = setTimeout(renderAll, 120); });

  // Same-origin iframe: match height to body content (grows and shrinks cleanly).
  var frame = document.getElementById('scatter-frame');
  if (frame) {
    var ro = null;
    var fit = function () {
      try {
        var doc = frame.contentDocument;
        if (!doc || !doc.body) return;
        var border = frame.offsetHeight - frame.clientHeight;
        var h = Math.ceil(doc.body.getBoundingClientRect().height);
        if (h > 0) frame.style.height = (h + border) + 'px';
      } catch (e) {}
    };
    // The frame follows this page's language and theme toggles.
    var sync = function () {
      try {
        var el = frame.contentDocument.documentElement;
        var l = root.getAttribute('data-lang') || 'en';
        el.setAttribute('data-lang', l);
        el.lang = l === 'zh' ? 'zh-Hant' : l === 'hans' ? 'zh-Hans' : 'en';
        if (root.hasAttribute('data-theme')) el.setAttribute('data-theme', root.getAttribute('data-theme'));
        else el.removeAttribute('data-theme');
      } catch (e) {}
    };
    var initFrame = function () {
      sync();
      fit();
      try {
        if (ro) ro.disconnect();
        ro = new ResizeObserver(fit);
        ro.observe(frame.contentDocument.body);
      } catch (e) {}
    };
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-lang', 'data-theme'] });
    frame.addEventListener('load', initFrame);
    try {
      if (frame.contentDocument && frame.contentDocument.readyState === 'complete' && frame.contentDocument.getElementById('chart')) {
        initFrame();
      }
    } catch (e) {}
  }
})();
