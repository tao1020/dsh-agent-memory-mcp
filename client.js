window.__ModuleLoader__.load({
  id: '@local/agent-memory-mcp',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const CSS = `
      .am-root {
        --am-accent:var(--dsw-alias-brand-primary);
        --am-bg:var(--dsw-alias-bg-base);
        --am-card:var(--dsw-alias-bg-layer-1);
        --am-line:var(--dsw-alias-border-l1);
        --am-edge:var(--dsw-alias-border-l2);
        --am-text:var(--dsw-alias-label-primary);
        --am-muted:var(--dsw-alias-label-secondary);
        --am-ok:var(--dsw-alias-state-success-primary);
        --am-error:var(--dsw-alias-state-error-primary);
        --am-warn:var(--dsw-alias-state-warn-primary);
        --am-tint:color-mix(in srgb,var(--am-accent) 9%,transparent);
        container:am / inline-size; width:100%; max-width:1480px; min-width:0;
        max-height:calc(100dvh - 76px); overflow:auto; overscroll-behavior:contain;
        scrollbar-width:thin; scrollbar-gutter:stable; margin-inline:auto; padding:clamp(14px,3%,36px) clamp(12px,4%,64px) 48px;
        font-size:.875rem; line-height:1.55; color:var(--am-text); overflow-wrap:anywhere;
      }
      .am-root,.am-root * {box-sizing:border-box}
      .am-root :is(button,input,select,summary,a,pre):focus-visible {outline:2px solid var(--am-accent);outline-offset:2px}
      .am-root :is(button,input) {font:inherit;color:inherit}
      .am-root button {cursor:pointer;appearance:none}
      .am-root button:disabled {cursor:not-allowed;opacity:.52}
      .am-root progress {display:block;width:100%;height:6px;accent-color:var(--am-accent);margin-block:8px}
      .am-side-icon,.am-icon {flex:none;display:block}
      .am-heading,.am-actions,.am-identity,.am-row,.am-badge,.am-section-head,.am-stat-label,.am-legend {display:flex;align-items:center;gap:8px;min-width:0}
      .am-heading,.am-actions,.am-section-head,.am-legend {flex-wrap:wrap}
      .am-heading,.am-row,.am-section-head {justify-content:space-between}
      .am-identity {gap:10px;flex-wrap:wrap}
      .am-mark {display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--am-tint);color:var(--am-accent)}
      .am-title {margin:0;font-size:20px;line-height:1.3;font-weight:650;letter-spacing:-.02em}
      .am-badge {display:inline-flex;gap:6px;color:var(--am-muted);font-size:.8125rem;flex:none}
      .am-dot {width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
      .am-dot[data-on=true] {background:var(--am-ok)}
      .am-tabs {display:flex;gap:clamp(8px,2.5cqi,26px);margin:16px 0 clamp(20px,3cqi,36px);border-bottom:1px solid var(--am-line);overflow-x:auto;scrollbar-width:thin;white-space:nowrap}
      .am-root .am-tab:focus-visible {outline-offset:-3px}
      .am-root .am-tab {display:flex;align-items:center;justify-content:center;gap:6px;padding:9px 3px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--am-muted);font-weight:550}
      .am-root .am-tab:hover {color:var(--am-text)}
      .am-root .am-tab[data-active=true] {color:var(--am-accent);border-color:currentColor;font-weight:650}
      .am-card {min-width:0;border:0;padding:0;margin:0}
      .am-grid,.am-split {display:grid;grid-template-columns:minmax(0,1fr);gap:22px;align-items:start}
      .am-split>* {min-width:0}
      .am-split>:not(:first-child) {padding-block-start:20px;border-block-start:1px solid var(--am-line)}
      .am-search {display:block;position:relative;isolation:isolate;overflow:hidden;border-radius:20px;padding:clamp(18px,4cqi,54px);background:color-mix(in srgb,var(--am-accent) 7%,var(--am-bg))}
      .am-rings {position:absolute;z-index:-1;inset-inline-end:-5%;inset-block-start:50%;transform:translateY(-50%);width:48%;color:var(--am-accent);pointer-events:none}
      .am-search-body {max-inline-size:62%}
      .am-search .am-section-title {font-size:clamp(1.3rem,.95rem + 1.5cqi,2.25rem);line-height:1.3;letter-spacing:.015em}
      .am-search .am-section-desc {margin-block-start:8px;line-height:1.7}
      .am-query {display:flex;align-items:center;gap:10px;background:var(--am-bg);border:1px solid var(--am-edge);border-radius:15px;padding:7px 7px 7px 17px;box-shadow:0 6px 18px color-mix(in srgb,var(--am-accent) 8%,transparent);color:var(--am-muted)}
      .am-query:focus-within {border-color:var(--am-accent);box-shadow:0 0 0 4px var(--am-tint)}
      .am-query .am-input {border:0;padding:6px 0;background:transparent;color:var(--am-text);font-size:1rem;flex:1}
      .am-query .am-input::placeholder {color:var(--am-muted)}
      .am-query .am-btn.primary {padding:9px 20px;flex:none;border-radius:10px}
      .am-results:not(:empty) {margin-block-start:16px;font-weight:600}
      .am-results+.am-pre {margin-block-start:10px;max-height:40dvh;font:inherit;line-height:1.85;white-space:pre-wrap}
      .am-workspace {margin-block-start:clamp(26px,3.5cqi,48px)}
      .am-pair {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr));gap:18px}
      .am-pair .am-stat {display:flex;flex-direction:column;align-items:start;gap:2px}
      .am-pair .am-stat-value {order:-1;margin:0;font-size:clamp(1.35rem,1rem + 1cqi,2rem)}
      .am-pair .am-stat-label {color:var(--am-text);font-size:inherit}
      .am-runtime {margin-block-start:18px}
      .am-runtime>summary {cursor:pointer;padding-block:8px;color:var(--am-muted);font-size:.8125rem}
      .am-runtime>summary:hover {color:var(--am-accent)}
      .am-history,.am-library {margin-block-start:26px}
      .am-distribution {display:flex;align-items:center;flex-wrap:wrap;gap:18px}
      .am-track {width:84px;height:84px;flex:none;transform:rotate(-90deg)}
      .am-distribution .am-legend {display:grid;gap:6px;margin:0;font-size:inherit;color:var(--am-text)}
      .am-recall-stats .am-legend:first-child {font-size:inherit;color:var(--am-text);font-weight:550}
      .am-library {background:var(--am-card);border-radius:14px;padding:18px}
      .am-settings>.am-card:only-child {max-inline-size:52rem}
      .am-settings .am-section-title,.am-settings legend {font-size:1.15rem;font-weight:650}
      .am-settings .am-actions:not(.am-section-head *) {margin-block-start:16px}
      .am-settings .am-section-desc {font-size:.8125rem;max-inline-size:66ch}
      .am-health-stats {background:var(--am-card);padding:20px;border-radius:14px}
      .am-quickstart {padding-inline-start:22px;line-height:2.2;margin:0}
      .am-quickstart li::marker {font-weight:650;color:var(--am-accent)}
      .am-stat-label,.am-stat-note,.am-note,.am-section-desc,.am-row-desc,.am-legend,.am-empty,.am-help-text {color:var(--am-muted);font-size:.8125rem}
      .am-stat-label .am-icon {color:var(--am-accent)}
      .am-stat-value {font-size:clamp(20px,3cqi,26px);line-height:1.25;font-weight:630;letter-spacing:-.025em;margin-top:6px}
      .am-stat-note,.am-section-desc,.am-row-desc {margin-top:3px}
      .am-stat-value,.am-legend,.am-recall-stats {font-variant-numeric:tabular-nums}
      .am-section:not(:first-child) {margin-block-start:24px}
      .am-section-head {margin-bottom:18px;gap:10px}
      .am-section-head>:first-child {flex:1 1 150px;min-width:0}
      .am-section-title {font-size:1.05rem;font-weight:650;line-height:1.5;margin:0}
      .am-row {padding:10px 0;border-top:1px solid var(--am-line);gap:12px}
      .am-row:last-child {padding-bottom:0}
      .am-row-main {min-width:0;flex:1}
      .am-row-title,.am-label {font-weight:550}
      .am-field {min-width:0;margin-bottom:12px;position:relative}
      .am-field label {display:block}
      .am-label {display:block;padding-inline-end:30px;min-height:24px}
      .am-field .am-input {margin-top:4px}
      .am-input {display:block;min-width:0;width:100%;padding:7px 10px;border:1px solid var(--am-edge);border-radius:8px;background:var(--am-bg)}
      .am-input:focus {border-color:var(--am-accent)}
      .am-input[aria-invalid=true] {border-color:var(--am-error)}
      .am-field-error {margin-top:4px;color:var(--am-error);font-size:.8125rem}
      .am-root select.am-input {appearance:auto;color:inherit;font:inherit;text-overflow:ellipsis;cursor:pointer}
      .am-actions>.am-input {flex:1 1 150px;width:auto}
      .am-grid.two {column-gap:18px;row-gap:0;align-items:start}
      .am-root .am-btn {display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--am-edge);background:var(--am-bg);border-radius:8px;padding:6px 12px;min-height:34px;font-weight:550}
      .am-root .am-btn.ghost {background:transparent;border-color:transparent;color:var(--am-muted)}
      .am-root .am-btn.primary {color:var(--am-bg);background:var(--am-text);border-color:var(--am-text)}
      .am-root .am-btn.danger {color:var(--am-error);border-color:transparent;background:transparent}
      .am-root .am-btn:not(:disabled):hover {border-color:var(--am-accent);box-shadow:0 0 0 2px var(--am-tint)}
      .am-root .am-toggle {position:relative;width:38px;height:24px;padding:0;flex:none;border:0;border-radius:20px;background:color-mix(in srgb,var(--am-muted) 60%,var(--am-bg))}
      .am-root .am-toggle[data-on=true] {background:var(--am-accent)}
      .am-toggle:after {content:'';position:absolute;top:4px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--am-bg)}
      .am-toggle[data-on=true]:after {transform:translateX(16px)}
      @media(prefers-reduced-motion:no-preference) {.am-toggle:after {transition:transform .14s ease}}
      .am-option {position:relative;border-top:1px solid var(--am-line);padding-block:9px}
      .am-option .am-row {padding:0 34px 0 0;border:none;min-height:26px}
      .am-help>summary {list-style:none;position:absolute;inset-inline-end:0;top:-2px;display:grid;place-items:center;width:26px;height:26px;cursor:pointer;color:var(--am-muted);border-radius:50%}
      .am-option .am-help>summary {top:9px}
      .am-help>summary span {display:grid;place-items:center;border-radius:50%;border:1.3px solid currentColor;width:16px;height:16px;font:600 11px/1 system-ui}
      .am-help[open]>summary,.am-help>summary:hover {color:var(--am-accent);background:var(--am-tint)}
      .am-help-text {padding:8px 10px;margin-top:6px;border-radius:7px;background:var(--am-tint);color:var(--am-text)}
      .am-note {margin-top:8px}
      .am-empty {padding:8px 0}
      .am-code,.am-pre {font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
      .am-code {color:var(--am-text)}
      .am-pre {white-space:pre-wrap;min-width:0;max-height:240px;overflow:auto;background:var(--am-bg);border:1px solid var(--am-line);border-radius:8px;padding:12px;margin:0}
      .am-notice {background:var(--am-tint);border-radius:8px;padding:10px 12px;margin:10px 0}
      .am-notice .am-btn {margin-inline-start:8px}
      .am-error {border-inline-start:3px solid var(--am-error);background:color-mix(in srgb,var(--am-error) 7%,transparent)}
      .am-link {color:var(--am-accent);text-decoration:none;font-weight:550}
      .am-link:hover {text-decoration:underline}
      .am-legend {gap:6px 15px;margin-top:8px}
      .am-legend span {display:inline-flex;align-items:center;gap:6px}
      .am-legend i {width:8px;height:8px;border-radius:2px}
      .am-runtime .am-row {flex-wrap:wrap}
      .am-runtime .am-row-main {flex:1 1 155px}
      @container am (min-width:460px) {
        .am-grid.two {grid-template-columns:repeat(auto-fit,minmax(min(100%,175px),1fr))}
        .am-runtime .am-row-main {display:grid;grid-template-columns:105px minmax(0,1fr);gap:12px;align-items:center}
        .am-runtime .am-row-desc {margin:0}
      }
      @container am (min-width:600px) {
        .am-health-stats {grid-template-columns:repeat(3,minmax(0,1fr))}
      }
      @container am (min-width:780px) {
        .am-split {grid-template-columns:minmax(0,1.12fr) minmax(0,1fr);gap:clamp(26px,4cqi,60px)}
        .am-split>:not(:first-child) {padding-block-start:0;border-block-start:0;border-inline-start:1px solid var(--am-line);padding-inline-start:clamp(26px,4cqi,60px)}
        .am-split>:only-child,.am-docs>:first-child {grid-column:1/-1}
        .am-docs>:nth-child(2) {border-inline-start:0;padding-inline-start:0}
        .am-docs .am-actions {max-width:52rem}
      }
      @container am (max-width:720px) {
        .am-search-body {max-inline-size:none}
        .am-rings {opacity:.35;width:56%;inset-inline-end:-19%;inset-block-start:18%}
        .am-search .am-section-desc {max-width:80%}
      }
      @container am (max-width:380px) {
        .am-query {padding:5px 5px 5px 10px;gap:4px}
        .am-query>.am-icon {display:none}
        .am-query .am-btn.primary {padding:7px 10px}
        .am-search .am-section-desc {max-width:none}
        .am-heading .am-badge {flex-basis:100%}
        .am-heading .am-identity {flex:1}
      }
      @container am (max-width:490px) {
        .am-tab .am-icon {display:none}
        .am-tabs {gap:0;justify-content:space-between}
        .am-tab {flex:1 0 38px}
        .am-identity {gap:7px}
        .am-heading .am-btn {padding:5px 8px}
      }
      @container am (max-width:260px) {.am-tabs {display:grid;grid-template-columns:repeat(3,1fr)}}
    `

    function ensureStyle() {
      if (typeof document === 'undefined' || !document.head) return
      const id = 'agent-memory-panel-style'
      let style = document.getElementById(id)
      if (!style) {
        style = document.createElement('style')
        style.id = id
        document.head.appendChild(style)
      }
      style.textContent = CSS
    }

    const failureHelp = {
      status: '无法读取记忆状态。请检查 DSH 和记忆插件是否已启用。',
      'settings-set': '未能确认设置已保存。请刷新核对，检查设置和目录写入权限后重试。',
      'key-add': '未能确认 Key 已添加。请先刷新核对列表，再检查重复项和数量限制。',
      'key-remove': '未能确认 Key 已删除。请刷新核对列表和目录写入权限。',
      models: '无法读取 DSH 模型列表，请刷新模型。自定义 API 仍可使用。',
      'test-model': '模型测试失败。请检查 DSH 登录和模型权限，或自定义 API 的地址与密钥。',
      'test-connection': '连接测试失败。请确认 mem 可执行，且所选记忆库的索引存在并可读。',
      recall: '搜索失败。请在“设置”检查命令和记忆库路径，或调整召回超时。',
      health: '体检失败。请检查 mem 和 store 路径后重新体检。',
      distill: '未能确认整理结果。请刷新查看队列，再检查模型和路径设置。',
    }

    async function post(method, payload, signal) {
      const response = await fetch(`/agent-memory/rpc/${method}`, {
        method: 'POST',
        signal,
        mode: 'same-origin', redirect: 'error',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload ?? {}),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || body?.ok !== true) {
        // Diagnostics can contain CLI output, request headers or credentials.
        throw Object.assign(new Error('RPC failed'), { status: response.status })
      }
      return body.value
    }

    function bytes(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '0 B'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(1)} MB`
    }

    function Badge({ on, children }) {
      return h('span', { className: 'am-badge', 'data-on': on ? 'true' : 'false' },
        h('span', { className: 'am-dot', 'data-on': on ? 'true' : 'false' }), children)
    }

    const glyphs = {
      memory: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
      overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
      health: 'M2 12h5l3-9 4 18 3-9h5',
      recall: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
      model: 'M6 6h12v12H6z M10 10h4v4h-4z M9 3v3 M15 3v3 M9 18v3 M15 18v3 M3 9h3 M3 15h3 M18 9h3 M18 15h3',
      settings: 'M3 7h4m5 0h9 M3 17h9m5 0h4 M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M12 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
      docs: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
      refresh: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5 M4 14a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
      queue: 'M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h11',
      pending: 'M3 13l3-9h12l3 9v7H3z M3 13h5l2 3h4l2-3h5',
      index: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0',
    }

    function icon(name, size = 16) {
      return h('svg', { className: 'am-icon', 'aria-hidden': true, width: size, height: size,
        viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: glyphs[name] }))
    }

    function Stat({ label, value, note, glyph }) {
      return h('div', { className: 'am-stat' },
        h('div', { className: 'am-stat-label' }, glyph && icon(glyph), label),
        h('div', { className: 'am-stat-value' }, value),
        note ? h('div', { className: 'am-stat-note' }, note) : null)
    }

    // Keep the preview open across the gap from the question mark to the text.
    function leaveOption({ currentTarget }) {
      const preview = currentTarget.querySelector('details[data-preview]')
      if (preview) dismiss(preview)
    }

    function dismiss(node) {
      node.open = false
      delete node.dataset.preview
    }

    // Native disclosure owns click/keyboard. A mouse preview is temporary until pinned.
    function help(label, text) {
      return h('details', { className: 'am-help',
        onKeyDown: (event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return
          event.stopPropagation()
          dismiss(event.currentTarget)
        },
      }, h('summary', {
        'aria-label': `${label}说明`,
        onPointerEnter: ({ currentTarget, pointerType }) => {
          const node = currentTarget.parentElement
          if (pointerType !== 'mouse' || node.open) return
          node.dataset.preview = 'true'
          node.open = true
        },
        onClick: (event) => {
          const node = event.currentTarget.parentElement
          if (!node.dataset.preview) return
          event.preventDefault()
          delete node.dataset.preview
        },
      }, h('span', { 'aria-hidden': true }, '?')),
      h('div', { className: 'am-help-text' }, text))
    }

    function Field({ label, hint, children, error, errorId }) {
      return h('div', { className: 'am-field', onPointerLeave: leaveOption },
        h('label', null, h('span', { className: 'am-label' }, label), children),
        hint && help(label, hint),
        error && h('div', { id: errorId, role: 'alert', className: 'am-field-error' }, error))
    }

    const numericFields = {
      maxItems: [1, 5, '最多注入条数', '1–5 条；默认 3'],
      maxChars: [200, 4000, '字符预算', '200–4000；默认 1200'],
      timeoutMs: [200, 10000, 'CLI 超时 (ms)', '自动召回最多等待 1500 ms，超时跳过；手动测试最长可设为 10000 ms。'],
      limit: [1, 10, '召回候选数', '交给预算裁剪前的候选条数'],
      maxQueryChars: [200, 8000, '查询字符上限', '默认 2000'],
      dedupeTtlMs: [0, 86400000, '去重窗口 (ms)', '同一会话内，已注入的记忆在这段时间内不再重复显示。填 0 关闭去重。'],
    }

    function numericError(name, value) {
      const [min, max] = numericFields[name]
      const n = Number(value)
      return String(value).trim() && Number.isInteger(n) && n >= min && n <= max ? '' : `请输入 ${min}–${max} 之间的整数。`
    }

    function numberField(name, form, update, validation) {
      const [min, max, label, hint] = numericFields[name]
      const error = validation.invalid[name] && numericError(name, form[name])
      const errorId = error ? `${validation.prefix}-${name}` : undefined
      return h(Field, { key: name, label, hint, error, errorId },
        h('input', { className: 'am-input', type: 'number', name, min, max, value: form[name],
          'aria-invalid': error ? true : undefined, 'aria-describedby': errorId,
          ref: node => {
            if (node && error && validation.focus.current === name) {
              validation.focus.current = null
              node.focus()
            }
          },
          onChange: e => update({ [name]: e.target.value }) }))
    }

    function Toggle({ label, on, onChange, disabled }) {
      return h('button', {
        type: 'button', className: 'am-toggle', 'data-on': on ? 'true' : 'false',
        role: 'switch', 'aria-checked': !!on, 'aria-label': label,
        disabled, onClick: onChange,
      })
    }

    function Section({ title, desc, right, children, id }) {
      return h('div', { className: 'am-section' },
        h('div', { className: 'am-section-head' },
          h('div', null,
            h('h3', { className: 'am-section-title', id }, title),
            desc ? h('div', { className: 'am-section-desc', id: id && `${id}-hint` }, desc) : null),
          right ? h('div', { className: 'am-actions' }, right) : null),
        children)
    }

    function recallStats(stats) {
      if (!Number.isFinite(stats?.requests)) return h('div', { className: 'am-empty' }, '暂时没有自动召回统计。')
      const number = (key) => Number.isFinite(stats[key]) ? stats[key] : '—'
      return h('div', { className: 'am-recall-stats' },
        h('div', { className: 'am-legend' },
          h('span', null, `请求 ${number('requests')} 次`),
          h('span', null, `注入 ${number('injected')} 次（${number('items')} 条）`),
          h('span', null, `最近耗时 ${stats.requests && Number.isFinite(stats.lastMs) ? stats.lastMs + ' ms' : '—'}`)),
        h('div', { className: 'am-legend' },
          h('span', null, `无结果 ${number('empty')}`),
          h('span', null, `失败 ${number('failed')}`),
          Number.isFinite(stats.timedOut) ? h('span', null, `其中超时 ${stats.timedOut}`) : null,
          h('span', null, `跳过 ${number('skipped')}`)))
    }

    function jobHistory(jobs) {
      const groups = [
        ['已完成', jobs?.succeeded, 'var(--am-ok)'],
        ['失败', jobs?.failed, 'var(--am-warn)'],
        ['已取消', jobs?.cancelled, 'var(--dsw-alias-state-idle-primary)'],
      ]
      const complete = groups.every(([, count]) => Number.isInteger(count) && count >= 0)
      const total = complete ? groups.reduce((sum, [, count]) => sum + count, 0) : 0
      let offset = 0
      return h('div', { className: 'am-history' },
        h(Section, { title: '历史任务', desc: '只统计已结束的任务，不含当前队列。' }),
        h('div', { className: 'am-distribution' },
          total > 0 ? h('svg', { className: 'am-track', 'aria-hidden': true, viewBox: '0 0 80 80', fill: 'none' },
            groups.map(([label, count, stroke]) => {
              if (!count) return null
              const start = offset
              offset += count
              return h('circle', { key: label, cx: 40, cy: 40, r: 33, pathLength: total, stroke, strokeWidth: 9,
                strokeDasharray: count + ' ' + (total - count), strokeDashoffset: -start })
            })) : null,
          h('div', { className: 'am-legend' }, groups.map(([label, count, background]) =>
            h('span', { key: label }, h('i', { style: { background }, 'aria-hidden': true }), label + ' ' + (count ?? '—'))))))
    }

    // Nested, off-centre growth rings are decorative, not a time series.
    function memoryRings() {
      return h('svg', { className: 'am-rings', viewBox: '0 0 480 300', fill: 'none', stroke: 'currentColor', 'aria-hidden': true },
        Array.from({ length: 29 }, (_, i) => h('path', { key: i,
          transform: 'translate(' + (234 + i * 1.7) + ' 148) rotate(' + (i * 2 - 34) + ') scale(' + (.08 + i * .042) + ')',
          d: 'M-163 -27 C-137 -100 -65 -75 -12 -121 S105 -146 130 -81 S218 12 157 64 S54 89 8 127 S-116 139 -131 84 S-185 46 -163 -27Z',
          vectorEffect: 'non-scaling-stroke', strokeWidth: i % 7 ? 1 : 1.6, opacity: .62 - i * .017,
        })),
        h('circle', { cx: 234, cy: 148, r: 4, fill: 'currentColor' }))
    }

    function Overview({ data, busy, searchId, searchError, distillBlock, feedback, onDistill, onTestRecall, recallQuery, setRecallQuery, recallResult }) {
      const status = data.status
      const missing = status.storeExists === false
      const pending = missing ? null : status.pending?.files
      const jobs = missing ? null : status.jobs
      const active = jobs?.active
      const route = data.settings.dshRoute
      const model = route ? `${route.provider} / ${route.model}` : data.settings.modelModel || status.model?.model
      const canRecall = !busy.recall && recallQuery.trim() !== ''
      const fileSize = (file) => file?.exists && Number.isFinite(file.bytes) ? bytes(file.bytes) : '—'
      return h('div', null,
        h('search', { className: 'am-search', 'aria-labelledby': searchId },
          memoryRings(),
          h('div', { className: 'am-search-body' },
            h(Section, { title: '搜索长期记忆', id: searchId, desc: `预览符合召回条件的记忆，最多 ${data.settings.maxItems ?? 3} 条。命中会留下访问记录，不会注入对话。` }),
            h('div', { className: 'am-query' }, icon('recall', 21),
              h('input', {
                className: 'am-input', type: 'search', autoComplete: 'off', enterKeyHint: 'search',
                value: recallQuery, placeholder: '例如：项目发布流程', maxLength: 2000,
                'aria-labelledby': searchId, 'aria-describedby': searchId + '-hint',
                onChange: (event) => setRecallQuery(event.target.value),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' || event.nativeEvent?.isComposing || event.keyCode === 229) return
                  event.preventDefault?.()
                  if (canRecall && !event.repeat) onTestRecall()
                },
              }),
              h('button', { type: 'button', className: 'am-btn primary', disabled: !canRecall, onClick: onTestRecall }, busy.recall ? '搜索中…' : '搜索')))),
        busy.recall ? h('progress', { 'aria-label': '搜索长期记忆' }) : null,
        searchError,
        h('div', { role: 'status', className: 'am-results' }, recallResult?.summary),
        recallResult?.text ? h('pre', { className: 'am-pre', tabIndex: 0 }, recallResult.text) : null,
        h('div', { className: 'am-split am-workspace' },
          h('section', null,
            h(Section, { title: '会话整理', desc: `会话内容将发送给${model ? `模型 ${model}` : '已保存的模型'}。每次最多处理 3 个任务，不会确认建议。`,
              right: h('button', { type: 'button', className: 'am-btn', disabled: !!busy.distill || !!distillBlock, onClick: onDistill }, busy.distill ? '整理中…' : '整理会话'),
            }),
            busy.distill ? h('progress', { 'aria-label': '整理会话' }) : null,
            feedback,
            distillBlock ? h('div', { className: 'am-notice' }, distillBlock) : null,
            h('div', { className: 'am-pair' },
              h(Stat, { glyph: 'queue', label: '活跃任务', value: active ?? '—',
                note: jobs?.other ? '仅统计可识别的任务' : active === 0 ? '无活跃任务' : active > 0 ? '写入队列' : '队列状态未知' }),
              h(Stat, { glyph: 'pending', label: '待确认建议', value: pending ?? '—', note: pending == null ? '建议数量未知' : '不计入写入队列' })),
            h('details', { className: 'am-runtime' },
              h('summary', null, '整理目标、命令与模型'),
              [
                ['整理目标', status.store, status.storeExists, '目录存在', '未找到'],
                ['命令', status.command, status.commandExists, '可执行', '未找到或不可执行'],
                status.model?.source === 'dsh'
                  ? ['整理模型', status.model.model, !status.model.sessionOnly, 'DSH 已选', '仅限会话']
                  : ['整理模型', status.model?.model, status.model?.hasKeys, `${status.model?.keyCount ?? '—'} 个 Key`, '需要 Key'],
              ].map(([label, value, on, yes, no]) => h('div', { className: 'am-row', key: label },
                h('div', { className: 'am-row-main' },
                  h('div', { className: 'am-row-title' }, label),
                  h('div', { className: 'am-row-desc am-code' }, value || '未配置')),
                h(Badge, { on }, on == null ? '未知' : on ? yes : no)))),
            jobHistory(jobs),
            jobs?.other > 0 ? h('div', { className: 'am-note' }, '另有 ' + jobs.other + ' 个任务状态未知，未计入分布。') : null),
          h('section', null,
            h(Section, { title: '自动召回', desc: '仅统计对话前的自动查询。' }),
            recallStats(data.recallStats ?? status.recallStats),
            h('div', { className: 'am-library' },
              h(Section, { title: '记忆库' }),
              h('div', { className: 'am-pair' },
                h(Stat, { glyph: 'index', label: '索引大小', value: fileSize(status.index), note: status.index?.exists === false ? '未找到索引' : 'index.db' }),
                h(Stat, { glyph: 'docs', label: '记忆摘要', value: fileSize(status.memory), note: status.memory?.exists === false ? '尚未生成' : 'MEMORY.md' }))))))
    }

    function RecallTab({ form, update, onSave, busy, validation }) {
      const options = [
        ['enabled', '自动注入记忆', '每轮对话前查找相关记忆。关闭后仍可手动测试召回。', !!form.enabled],
        ['skipSubagents', '跳过子智能体', '子智能体不自动召回，避免重复注入。', !!form.skipSubagents],
        ['deprioritizeEvents', '降低事件优先级', '同等相关时，优先显示规则和事实。', form.deprioritizeEvents !== false],
        ['relativeTime', '标注相对时间', '在记忆旁显示“3 天前”等标注，帮助判断信息是否过时。', form.relativeTime !== false],
      ]
      return h('div', { className: 'am-split am-settings' },
        h('div', { className: 'am-card' },
          h(Section, { title: '自动召回', desc: '开关立即生效，数值参数需单独保存。' }),
          options.map(([key, label, description, on]) => h('div', { key, className: 'am-option', onPointerLeave: leaveOption },
            h('div', { className: 'am-row' },
              h('div', { className: 'am-row-title' }, label),
              h(Toggle, { label, on, disabled: !!busy.write, onChange: () => onSave({ [key]: !on }) })),
            help(label, description)))),
        h('div', { className: 'am-card' },
          h(Section, { title: '召回参数' }),
          h('div', { className: 'am-grid two', style: { marginTop: 12 } },
            saveFields.recall.map(name => numberField(name, form, update, validation))),
          h('div', { className: 'am-actions' },
            h('button', { type: 'button', className: 'am-btn primary', disabled: !!busy.write, onClick: () => onSave() }, busy.write === 'recall' ? '保存中…' : '保存召回参数'))))
    }

    function routeKey(route) {
      return route ? JSON.stringify([route.provider, route.model]) : ''
    }

    function expectedRoute(settings) {
      if (settings.dshRoute) return settings.dshRoute
      if (settings.modelBaseUrl) return { baseUrl: settings.modelBaseUrl, model: settings.modelModel }
    }

    function ModelTab({ data, form, catalog, reload, update, onSave, onTestModel, onAddKey, onRemoveKey, keyValue, setKeyValue, keyLabel, setKeyLabel, busy, testResult, reuse, setReuse, conflict, discardModel }) {
      const route = form.dshRoute
      const restricted = data.status.model?.sessionOnly && routeKey(route) === routeKey(data.status.model)
      const groups = catalog?.groups ?? []
      const missing = !!route && !groups.some(group => group.id === route.provider && group.models.some(item => item.id === route.model))
      const changed = routeKey(route) !== routeKey(data.settings.dshRoute) || (!route &&
        (form.modelBaseUrl !== data.settings.modelBaseUrl || form.modelModel !== data.settings.modelModel))
      const locked = !!(busy.write || busy.distill || busy.model || conflict)
      const keys = Array.isArray(form.keys) ? form.keys : []
      const newAddress = !route && keys.length > 0 && form.modelBaseUrl !== data.settings.modelBaseUrl
      const confirmed = reuse?.confirmKeyReuse === form.modelBaseUrl
      const invalid = !route && (!form.modelBaseUrl?.trim() || !form.modelModel?.trim() || (newAddress && !confirmed))
      return h('div', { className: 'am-split am-settings' },
        h('div', { className: 'am-card' },
          h(Section, { title: '整理模型', desc: '通过本机桥整理时，会话内容会发给所选模型。不会改变聊天模型。',
            right: h('button', { type: 'button', className: 'am-btn ghost', disabled: !!busy.catalog, onClick: reload }, busy.catalog ? '加载中…' : '刷新模型') }),
          h(Field, { label: '模型', hint: '列表与标题模型共用。选择 DSH 模型后沿用已有登录，无需再填密钥。' },
            h('select', { name: 'dshRoute', className: 'am-input', value: routeKey(route), disabled: locked,
              onChange: e => {
                const value = e.target.value
                const [provider, model] = value ? JSON.parse(value) : []
                update({ dshRoute: value ? { provider, model } : null })
              } },
            missing ? h('option', { value: routeKey(route), disabled: true }, restricted ? `Loop · ${route.model}（仅限会话）` : `${route.provider} · ${route.model}（${busy.catalog ? '加载中' : '不可用'}）`) : null,
            groups.map(group => h('optgroup', { key: group.id, label: group.name }, group.models.map(item =>
              h('option', { key: item.id, value: routeKey({ provider: group.id, model: item.id }) }, `${group.name} · ${item.name}`)))),
            h('option', { value: '' }, '自定义 API（OpenAI 兼容）'))),
          restricted ? h('div', { className: 'am-note', role: 'status' }, '此 Loop 模型仅限会话，后台整理无法使用。请改选其他服务商的模型并保存。') :
          !busy.catalog && (missing || catalog?.partial || catalog && !groups.length) ? h('div', { className: 'am-note', role: 'status' },
            missing ? '所选模型不可用。请检查 DSH 中的登录状态，或选择其他模型。' : groups.length ? '部分服务商未能加载，请稍后刷新模型。' : '暂无可选模型。请先在 DSH 中接入模型，或使用自定义 API。') : null,
          route ? (restricted ? null : h('div', { className: 'am-note' }, '沿用 DSH 授权，无需另填密钥。仅限 Loop 会话的模型不在列表中。')) :
            h('div', { className: 'am-grid two', style: { marginTop: 10 } },
              h(Field, { label: 'Base URL', hint: '仅用于自定义 API。请确认地址可信，直连时会发送已保存的密钥。' },
                h('input', { className: 'am-input', value: form.modelBaseUrl || '', disabled: locked && !conflict, readOnly: conflict, onChange: e => update({ modelBaseUrl: e.target.value }) })),
              h(Field, { label: '模型 ID', hint: '自定义服务商提供的模型名称。' },
                h('input', { className: 'am-input', value: form.modelModel || '', disabled: locked && !conflict, readOnly: conflict, onChange: e => update({ modelModel: e.target.value }) }))),
          conflict ? h('div', { className: 'am-notice am-error', role: 'alert' },
            '已保存的模型或地址已变更：', data.settings.dshRoute
              ? `${data.settings.dshRoute.provider} / ${data.settings.dshRoute.model}`
              : `${data.settings.modelBaseUrl} · ${data.settings.modelModel}`,
            '。请先保留需要的草稿内容，再撤销模型修改并重新编辑。') : null,
          newAddress && !conflict ? h('label', { className: 'am-note' },
            h('input', { type: 'checkbox', checked: confirmed, disabled: locked, onChange: e => setReuse(e.target.checked
              ? { confirmKeyReuse: form.modelBaseUrl, expectedKeyIds: keys.map(key => key.id) } : null) }),
            ` 我确认将已有的 ${keys.length} 个密钥用于新地址：${form.modelBaseUrl}`) : null,
          h('div', { className: 'am-actions' },
            h('button', { type: 'button', className: 'am-btn primary', disabled: locked || missing || invalid || !changed, onClick: () => onSave() }, busy.write === 'model' ? '保存中…' : '保存模型设置'),
            h('button', { type: 'button', className: 'am-btn', disabled: locked || missing || changed || (!route && !keys.length), onClick: onTestModel }, busy.model ? '测试中…' : '测试模型'),
            changed || conflict ? h('button', { type: 'button', className: 'am-btn ghost', disabled: !!busy.write, onClick: discardModel }, '撤销模型修改') : null,
            changed && !conflict ? h('span', { className: 'am-note' }, '保存后可测试') : null),
          testResult && !changed && !missing ? h('pre', { className: 'am-pre', role: 'status', style: { marginTop: 10 } }, testResult) : null),
        route ? null : h('fieldset', { className: 'am-card', disabled: changed || locked, style: { minWidth: 0, marginInline: 0 } },
          h('legend', { className: 'am-row-title' }, '自定义 API 密钥'),
          h('div', { className: 'am-note' }, changed ? '保存模型设置后可管理密钥。' : '密钥只保存在本机，按列表顺序轮换。'),
          keys.length === 0
            ? h('div', { className: 'am-note' }, '仅自定义 API 需要密钥。也可以从上方直接选择 DSH 模型。')
            : keys.map((key, index) => h('div', { className: 'am-row', key: key.id || `${index}` },
              h('div', { className: 'am-row-main' },
                h('div', { className: 'am-row-title' }, `${index + 1}. ${key.label || `Key ${index + 1}`}`),
                h('div', { className: 'am-row-desc' }, h('span', { className: 'am-code' }, key.masked || '••••••••'))),
              h('button', { type: 'button', className: 'am-btn danger', disabled: changed || locked, 'aria-label': `删除第 ${index + 1} 个密钥`, onClick: () => onRemoveKey(key.id) }, '删除'))),
          h('div', { className: 'am-grid two', style: { marginTop: 10 } },
            h(Field, { label: '新 API Key', hint: '使用 Bearer 密钥。遇到鉴权失败、限流或服务端错误时，自动尝试下一个。' },
              h('input', {
                className: 'am-input', type: 'password', value: keyValue, disabled: busy.write === 'key-add',
                placeholder: '粘贴一个 Key', autoComplete: 'off',
                onChange: (e) => setKeyValue(e.target.value),
              })),
            h(Field, { label: '备注（可选）', hint: '例如 主账号 / 备用账号' },
              h('input', { className: 'am-input', value: keyLabel, disabled: busy.write === 'key-add', placeholder: '备用账号', onChange: (e) => setKeyLabel(e.target.value) }))),
          h('div', { className: 'am-actions' },
            h('button', { type: 'button', className: 'am-btn primary', disabled: !!busy.write || keyValue.trim() === '', onClick: onAddKey }, busy.write === 'key-add' ? '添加中…' : '添加 Key')),
          h('div', { className: 'am-note' }, `已保存 ${keys.length} 个 Key`)))
    }

    function SettingsTab({ form, update, onSave, busy, discardPaths, onConnect, connection, connectionError, validation }) {
      return h('div', { className: 'am-split am-settings' },
        h('div', { className: 'am-card' },
          h(Section, { title: '后端路径', desc: '换机器或换 venv 时改这里；保存后下一次召回立即使用新值。' }),
          h(Field, { label: 'mem 可执行文件', hint: 'Python venv 里的 mem；不是 mem-mcp' },
            h('input', { className: 'am-input', value: form.command, onChange: (e) => update({ command: e.target.value }) })),
          h(Field, { label: '记忆库目录', hint: '包含 MEMORY.md、.index/index.db、.state 的目录' },
            h('input', { className: 'am-input', value: form.store, onChange: (e) => update({ store: e.target.value }) })),
          h('div', { className: 'am-actions' },
            h('button', { type: 'button', className: 'am-btn primary', disabled: !!busy.write, onClick: () => onSave('paths') }, busy.write === 'paths' ? '保存中…' : '保存路径'),
            h('button', { type: 'button', className: 'am-btn', disabled: !!busy.write || !form.pathBase, onClick: discardPaths }, '撤销路径修改'),
            h('button', { type: 'button', className: 'am-btn', disabled: !!(busy.write || busy.connection || form.pathBase), onClick: onConnect }, busy.connection ? '测试中…' : '测试连接')),
          connectionError && !form.pathBase ? h('div', { className: 'am-notice am-error', role: 'alert' }, connectionError) :
            h('div', { className: 'am-note', role: 'status' }, form.pathBase ? '保存或撤销路径修改后可测试连接。'
              : busy.connection ? '正在检查命令和索引…' : connection || '测试连接只检查命令和索引，不会调用模型或写入记忆。')),
        h('div', { className: 'am-card' },
          h(Section, { title: '文档与高级参数', desc: '文档地址会显示在“文档”页；高级参数一般不用改。' }),
          h(Field, { label: '文档地址' },
            h('input', { className: 'am-input', 'aria-label': '文档地址', value: form.docsUrl, onChange: (e) => update({ docsUrl: e.target.value }) })),
          h('div', { className: 'am-grid two' },
            numberField('maxQueryChars', form, update, validation),
            numberField('dedupeTtlMs', form, update, validation)),
          h('div', { className: 'am-actions' },
            h('button', { type: 'button', className: 'am-btn primary', disabled: !!busy.write, onClick: () => onSave() }, busy.write === 'settings' ? '保存中…' : '保存设置'))))
    }

    function DocsTab({ form, update, onSave, onOpenDocs, busy }) {
      const links = [
        ['本项目 README', '安装、配置、召回协议与限制', 'https://github.com/tao1020/dsh-agent-memory-mcp#readme'],
        ['本项目 AGENTS.md', '上游来源、固定 commit、改动边界', 'https://github.com/tao1020/dsh-agent-memory-mcp/blob/main/AGENTS.md'],
        ['agent-memory 上游', 'Python 内核与 MCP 工具', 'https://github.com/tigerless-labs/agent-memory'],
        ['dsh-prime-memory', 'UI/自动召回的设计参考（MIT）', 'https://github.com/drscrewdriver/dsh-prime-memory'],
        ['DSH 插件文档', 'Host/Client 插件 API', 'https://github.com/deepseek-ai/dsh'],
      ]
      return h('div', { className: 'am-split am-settings am-docs' },
        h('div', { className: 'am-card' },
          h(Section, { title: '文档地址', desc: '这个地址会作为插件里的“打开文档”入口。' }),
          h('div', { className: 'am-actions' },
            h('input', { className: 'am-input', 'aria-label': '文档地址', value: form.docsUrl, onChange: (e) => update({ docsUrl: e.target.value }) }),
            h('button', { type: 'button', className: 'am-btn primary', disabled: !!busy.write, onClick: () => onSave() }, busy.write === 'docs' ? '保存中…' : '保存'),
            h('button', { type: 'button', className: 'am-btn', onClick: onOpenDocs }, '打开'))),
        h('div', { className: 'am-card' },
          h(Section, { title: '参考链接', desc: '代码只借鉴设计；许可证和来源写在 NOTICE/AGENTS。' }),
          links.map(([title, desc, url]) => h('div', { className: 'am-row', key: url },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, h('a', { className: 'am-link', href: url, target: '_blank', rel: 'noreferrer' }, title)),
              h('div', { className: 'am-row-desc' }, desc)),
            h('a', { className: 'am-link', href: url, target: '_blank', rel: 'noreferrer', 'aria-label': `打开：${title}` }, '打开')))),
        h('div', { className: 'am-card' },
          h(Section, { title: '快速使用', desc: '插件安装后无需额外端口或 launchd；后台蒸馏仍由现有 worker 负责。' }),
          h('ol', { className: 'am-quickstart' },
            h('li', null, '在“设置”核对命令和记忆库目录。'),
            h('li', null, '在“召回”开启自动注入。'),
            h('li', null, '在“概览”搜索长期记忆，或开始新一轮对话。'),
            h('li', null, '需要手动处理任务时，在“概览”点击“整理会话”。'))))
    }

    function SidePanelEntry(props) {
      const requested = Number(props?.size)
      const edge = Number.isFinite(requested) && requested > 0 ? requested : 17
      return h('svg', {
        className: 'am-side-icon', width: edge, height: edge,
        viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: '1.8', strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('rect', { x: '7', y: '7', width: '10', height: '10', rx: '2' }),
        h('path', { d: 'M9 3v2M12 3v2M15 3v2M9 19v2M12 19v2M15 19v2M3 9h2M3 12h2M3 15h2M19 9h2M19 12h2M19 15h2' }),
        h('path', { d: 'M10 10h4v4h-4z' }))
    }

    const PROPOSAL_KIND_LABELS = {
      'abstract-review': '摘要复核',
      merge: '合并',
      supersede: '取代',
    }

    function proposalKindLabel(kind) {
      return PROPOSAL_KIND_LABELS[kind] ?? (kind || '未知类型')
    }

    function HealthTab({ health, loading, onReload, onProposals }) {
      const inspect = health?.inspect ?? null
      const proposals = health?.proposals ?? null
      const dream = health?.dream ?? null
      const errors = Array.isArray(health?.errors) ? health.errors : []
      const byKind = proposals?.byKind ?? {}
      const kindOrder = ['merge', 'supersede', 'abstract-review']
      const kindNotes = kindOrder.map((kind) => `${proposalKindLabel(kind)} ${byKind[kind] ?? 0}`)
      for (const [kind, count] of Object.entries(byKind)) {
        if (!kindOrder.includes(kind)) kindNotes.push(`${proposalKindLabel(kind)} ${count}`)
      }
      const groups = Object.entries(byKind)
        .sort((a, b) => b[1] - a[1])
        .map(([kind, count]) => ({
          kind,
          count,
          items: (proposals?.sample ?? []).filter((item) => (item.kind || 'unknown') === kind),
        }))
      return h('div', null,
        h('div', { className: 'am-card' },
          h(Section, {
            title: '记忆体检',
            desc: '点击“计算提案”查看只读 SQLite 索引汇总和提案（proposals）。快速体检只读取 dream-status。',
            right: h('div', { className: 'am-actions' },
              h('button', { type: 'button', className: 'am-btn', disabled: loading, onClick: onReload }, '快速体检'),
              h('button', { type: 'button', className: 'am-btn primary', disabled: loading, onClick: onProposals }, '计算提案')),
          }),
          loading ? h('div', { role: 'status' }, '正在体检，计算提案可能需要几十秒。', h('progress', { 'aria-label': '记忆体检' })) : null,
          errors.length > 0
            ? h('div', { className: 'am-notice am-error', role: 'status' },
              '读取失败：', errors.map(({ cmd }) => ['proposals', 'dream-status'].includes(cmd) ? cmd : '索引汇总').join('、'),
              '。请检查路径和命令版本后重新体检。')
            : null,
          !health && !loading ? h('div', { className: 'am-empty' }, '点击“快速体检”查看 Dream 任务状态。') : null,
          health && Number.isFinite(health.elapsedMs)
            ? h('div', { className: 'am-note' }, `耗时 ${health.elapsedMs} ms`)
            : null),
        health ? h('div', { className: 'am-grid am-section am-health-stats' },
          h(Stat, {
            label: '待确认提案',
            value: proposals ? proposals.count : '—',
            note: health.quick ? '点击“计算提案”查看' : proposals ? kindNotes.join(' · ') : '提案命令失败',
          }),
          h(Stat, {
            label: '失效记忆',
            value: inspect?.invalid ?? '—',
            note: health.quick ? '点击“计算提案”查看索引' : Number.isFinite(inspect?.total) ? `索引 ${inspect.total} 条 · 同名额外文件 ${inspect.duplicates ?? 0} 份` : '索引不可读',
          }),
          h(Stat, {
            label: 'Dream 状态',
            value: dream?.status ?? '—',
            note: dream && dream.sessionsSince !== null ? `已 ${dream.sessionsSince} 个会话未跑` : 'dream-status 命令失败',
          })) : null,
        health && !health.quick ? h('div', { className: 'am-card am-section' },
          h(Section, {
            title: '待确认提案清单',
            desc: proposals && proposals.count > 0
              ? `共 ${proposals.count} 条，按类型分组；最多显示 ${Math.min((proposals.sample ?? []).length, 20)} 条样本`
              : '来自 mem proposals --json',
          }),
          groups.length === 0
            ? h('div', { className: 'am-empty' }, proposals ? '没有待确认的提案。' : '提案数据不可用，请重新体检。')
            : groups.map((group) => h('div', { key: group.kind, className: 'am-section' },
              h('h4', { className: 'am-section-title' }, `${proposalKindLabel(group.kind)} · ${group.count}`),
              group.items.length === 0
                ? h('div', { className: 'am-empty' }, '这次返回的样本里没有这一类。')
                : group.items.map((item, index) => h('div', { className: 'am-row', key: item.id || `${group.kind}-${index}` },
                  h('div', { className: 'am-row-main' },
                    h('div', { className: 'am-row-title' }, proposalKindLabel(item.kind || group.kind)),
                    h('div', { className: 'am-row-desc' }, item.reason || '没有给出原因'),
                    (item.targets ?? []).length > 0
                      ? h('div', { className: 'am-row-desc' }, '目标：', h('span', { className: 'am-code' }, (item.targets ?? []).join(' / ')))
                      : null,
                    item.evidence
                      ? h('div', { className: 'am-row-desc' }, h('span', { className: 'am-code' }, item.evidence))
                      : null)))))) : null)
    }

    const saveFields = {
      recall: ['maxItems', 'maxChars', 'timeoutMs', 'limit'],
      paths: ['command', 'store'],
      settings: ['docsUrl', 'maxQueryChars', 'dedupeTtlMs'],
      model: ['dshRoute', 'modelBaseUrl', 'modelModel'],
      docs: ['docsUrl'],
    }

    function sameTarget(a, b) {
      return a?.command === b?.command && a?.store === b?.store
    }

    function distillDisabledReason({ status, settings }, busy, stale) {
      if (status.model?.sessionOnly) return '此 Loop 模型仅限会话，请在“模型”页改选其他服务商并保存。'
      if (stale || !sameTarget(status, settings)) return '状态尚未同步，请刷新并确认整理目标。'
      if (routeKey(settings.dshRoute) !== routeKey(status.model?.source === 'dsh' ? status.model : null)) return '整理模型已变更，请刷新状态。'
      if (!settings.dshRoute && status.model?.source === 'plugin' && (status.model.model !== settings.modelModel || status.model.baseUrl !== settings.modelBaseUrl)) return '直连设置已变更，请刷新状态。'
      if (!settings.dshRoute && (!status.model?.hasKeys || settings.keyCount === 0)) return '请在“模型”页选择 DSH 模型，或为自定义 API 添加 Key。'
      if (!status.command || !status.store || !status.commandExists || status.storeExists === false) return '请在“设置”检查 mem 和 store 路径。'
      if (busy.write) return '请等待设置保存完成。'
      return ''
    }

    function Panel(props) {
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState({})
      const [invalid, setInvalid] = useState({})
      const validation = { prefix: React.useId(), invalid, focus: useRef(null) }
      const conflict = !!draft.modelBase && JSON.stringify(draft.modelBase) !== JSON.stringify(expectedRoute(data.settings))
      // Keep a conflicting custom API draft visible even if the other window switched to DSH.
      const originalApi = conflict && draft.modelBase.baseUrl
        ? { dshRoute: null, modelBaseUrl: draft.modelBase.baseUrl, modelModel: draft.modelBase.model } : null
      const form = data && { ...data.settings, ...originalApi, ...draft }
      const [tab, setTab] = useState('overview')
      const [busy, setBusy] = useState({})
      const [errors, setErrors] = useState({})
      const [notice, setNotice] = useState(null)
      const [distillResult, setDistillResult] = useState('')
      const [query, setQuery] = useState('')
      const [recallResult, setRecallResult] = useState(null)
      const [testResult, setTestResult] = useState('')
      const [catalog, setCatalog] = useState(null)
      const [reuse, setReuse] = useState(null)
      const modelTarget = useRef('')
      const [keyValue, setKeyValue] = useState('')
      const [keyLabel, setKeyLabel] = useState('')
      const [health, setHealth] = useState(null)
      const [connection, setConnection] = useState('')
      const noticeTimer = useRef(null)
      const requests = useRef({})
      const target = useRef(null)

      const flash = useCallback((text, error = false) => {
        setNotice({ text, error })
        if (noticeTimer.current) clearTimeout(noticeTimer.current)
        if (!error) noticeTimer.current = setTimeout(() => setNotice(null), 5000)
      }, [])

      // The ref closes the gap before React commits disabled controls. A forced
      // status refresh supersedes an older poll, including its catch/finally.
      const request = useCallback(async (group, method, payload, accept, replace = false, action = method) => {
        const previous = requests.current[group]
        if (previous && !replace) return
        previous?.abort()
        const controller = new AbortController()
        requests.current[group] = controller
        setBusy((state) => ({ ...state, [group]: action }))
        const timeoutMs = { status: 10000, health: 95000, distill: 130000, 'test-model': 180000 }[method] ?? 20000
        const timer = setTimeout(() => controller.abort('timeout'), timeoutMs)
        controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
        try {
          const value = await (props.rpc ?? post)(method, payload, controller.signal)
          if (controller.signal.aborted) return
          if (method === 'status' && (!value?.settings || !value?.status)) throw new Error('Invalid status')
          setErrors((state) => state[group] ? { ...state, [group]: '' } : state)
          accept(value)
        } catch (error) {
          if (controller.signal.aborted && controller.signal.reason !== 'timeout') return
          const detail = controller.signal.aborted ? '请求超时。' : Number.isInteger(error?.status) && error.status >= 400 ? `HTTP ${error.status}。` : ''
          const help = method === 'distill' && error?.status === 412
            ? '本机模型桥未就绪或已被其他实例接管，未开始整理。请检查 DSH 实例后重试。'
            : method === 'recall' && error?.status === 409
            ? '检索目标已变更，请刷新页面并核对路径后重新输入。'
            : ['health', 'test-connection'].includes(method) && error?.status === 409
            ? '记忆库或命令已变更，请刷新并核对路径。'
            : ['settings-set', 'key-add', 'key-remove'].includes(method) && error?.status === 409
            ? '设置冲突，请刷新并核对路径、模型和密钥。其他实例改过配置时，请重启当前实例。'
            : ['distill', 'test-model'].includes(method) && error?.status === 409
            ? '整理目标或模型已变更，或已有任务在运行。请刷新并重新确认。'
            : ['distill', 'test-model', 'settings-set'].includes(method) && error?.status === 503
            ? '所选模型不可用，请检查 DSH 登录并刷新模型列表。'
            : failureHelp[method]
          setErrors((state) => ({ ...state, [group]: detail + help }))
        } finally {
          clearTimeout(timer)
          if (requests.current[group] === controller) {
            delete requests.current[group]
            setBusy((state) => ({ ...state, [group]: null }))
          }
        }
      }, [props.rpc])

      const cancelRead = useCallback((group) => {
        if (requests.current[group]) {
          requests.current[group].abort()
          delete requests.current[group]
          setBusy((state) => ({ ...state, [group]: null }))
        }
        setErrors((state) => state[group] ? { ...state, [group]: '' } : state)
      }, [])

      // Invalidate at acceptance time, not in a later render effect: a slow
      // read from the old store may settle before the component re-renders.
      const syncTarget = useCallback(({ command, store }) => {
        if (target.current && !sameTarget(target.current, { command, store })) {
          cancelRead('health')
          cancelRead('recall')
          cancelRead('connection')
          setConnection('')
          setQuery('')
          setHealth(null)
          setRecallResult(null)
          setDistillResult('')
          setErrors((state) => ({ ...state, distill: '' }))
        }
        target.current = { command, store }
      }, [cancelRead])

      const syncModel = useCallback((settings) => {
        const key = JSON.stringify([expectedRoute(settings), settings.keys?.map(k => k.id)])
        if (modelTarget.current && modelTarget.current !== key) {
          cancelRead('model')
          setTestResult('')
          setReuse(null)
          setKeyLabel('')
          setKeyValue('')
        }
        modelTarget.current = key
      }, [cancelRead])

      const load = useCallback((poll = false) => request('status', 'status', undefined, (value) => {
        syncTarget(value.status)
        syncModel(value.settings)
        setData(value)
      }, !poll), [request, syncTarget, syncModel])

      useEffect(() => {
        ensureStyle()
      }, [])

      useEffect(() => {
        const poll = () => {
          if (typeof document === 'undefined' || !document.hidden) return load(true)
        }
        poll()
        const timer = setInterval(poll, 20000)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', poll)
        return () => {
          clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', poll)
          for (const controller of Object.values(requests.current)) controller.abort()
          requests.current = {}
          if (noticeTimer.current) clearTimeout(noticeTimer.current)
        }
      }, [load])

      const update = useCallback((patch) => {
        const pathEdit = saveFields.paths.some(key => Object.hasOwn(patch, key))
        setDraft((current) => {
          const next = { ...current, ...patch }
          if (pathEdit && !current.pathBase) {
            next.pathBase = { expectedStore: data.settings.store, expectedCommand: data.settings.command }
          }
          return next
        })
      }, [data])

      function discardPaths() {
        setDraft(({ command, store, pathBase, ...remaining }) => remaining)
      }

      function discardModel() {
        setDraft(({ dshRoute, modelBaseUrl, modelModel, modelBase, ...remaining }) => remaining)
        setReuse(null)
        setTestResult('')
        setKeyLabel('')
        setKeyValue('')
      }

      function updateModel(patch) {
        setReuse(null)
        setTestResult('')
        cancelRead('model')
        if (patch.dshRoute) {
          setKeyLabel('')
          setKeyValue('')
        }
        setDraft(current => {
          const next = { ...current, ...patch }
          if (patch.dshRoute) {
            delete next.modelBaseUrl
            delete next.modelModel
          }
          for (const key of saveFields.model) {
            if (key === 'dshRoute' ? routeKey(next[key]) === routeKey(data.settings[key]) : next[key] === data.settings[key]) delete next[key]
          }
          if (saveFields.model.some(key => Object.hasOwn(next, key))) next.modelBase ??= expectedRoute(data.settings)
          else delete next.modelBase
          return next
        })
      }

      function loadModels() {
        setCatalog(null)
        return request('catalog', 'models', {}, setCatalog, true)
      }

      const save = useCallback(async (section = tab) => {
        // Switches save just their boolean; never send other drafts or Key metadata.
        const next = typeof section === 'string'
          ? Object.fromEntries(saveFields[section].filter((key) => Object.hasOwn(draft, key)).map((key) => [key, draft[key]]))
          : section
        if (!Object.keys(next).length) return flash('此处没有待保存的更改')
        if (section === 'model' && conflict) return
        const bad = Object.keys(next).filter(key => Object.hasOwn(numericFields, key) && numericError(key, next[key]))
        if (bad.length) {
          validation.focus.current = bad[0]
          setInvalid(current => ({ ...current, ...Object.fromEntries(bad.map(key => [key, true])) }))
          return
        }
        const guard = section === 'model' ? { expectedRoute: draft.modelBase, ...reuse }
          : section === 'paths' ? draft.pathBase : {}
        return request('write', 'settings-set', { settings: next, ...guard }, (value) => {
          syncTarget(value.settings)
          syncModel(value.settings)
          setDraft((current) => {
            const remaining = { ...current }
            for (const key of Object.keys(next)) {
              if (current[key] === next[key]) delete remaining[key]
            }
            if (section === 'model') delete remaining.modelBase
            if (section === 'paths') {
              if (saveFields.paths.some(key => Object.hasOwn(remaining, key))) {
                remaining.pathBase = { expectedStore: value.settings.store, expectedCommand: value.settings.command }
              } else delete remaining.pathBase
            }
            return remaining
          })
          setInvalid(current => Object.fromEntries(Object.entries(current).filter(([key]) => !Object.hasOwn(next, key))))
          setData((current) => current ? { ...current, settings: value.settings } : current)
          const label = { model: '模型设置', paths: '路径', settings: '文档与高级参数', docs: '文档地址', recall: '召回参数' }[section] ?? '开关'
          flash(`${label}已保存`)
          load()
        }, false, typeof section === 'string' ? section : 'toggle')
      }, [request, flash, draft, load, tab, syncTarget, syncModel, conflict, reuse])

      function changeKey(method, payload) {
        return request('write', method, { ...payload, expectedRoute: expectedRoute(data.settings) }, ({ keys, keyCount }) => {
          setData((current) => ({ ...current, settings: { ...current.settings, keys, keyCount } }))
          if (method === 'key-add') {
            setKeyValue('')
            setKeyLabel('')
          }
          flash(method === 'key-add' ? 'API Key 已保存' : 'API Key 已删除')
          load()
        })
      }

      const refresh = useCallback(() => load(), [load])

      function changeQuery(value) {
        setQuery(value)
        setRecallResult(null)
        cancelRead('recall')
      }

      function testRecall() {
        if (!query.trim() || requests.current.recall) return
        setRecallResult(null)
        const { store, command } = data.settings
        return request('recall', 'recall', { query: query.trim(), expectedStore: store, expectedCommand: command }, ({ count, ids, elapsedMs, text }) => {
          const hint = ids.length ? '' : count ? '。候选均被过滤，请在“召回”页检查召回参数和字符预算。' : '。没有命中，请换个关键词或检查索引。'
          setRecallResult({
            summary: `召回预览 · ${count} 条候选，${ids.length} 条可注入 · ${elapsedMs} ms${hint}`,
            text: ids.length ? text : '',
          })
        })
      }

      function testModel() {
        setTestResult('')
        return request('model', 'test-model', { expectedRoute: expectedRoute(data.settings) }, (value) => {
          const reply = value.text?.trim() === 'OK' ? '回复 OK' : '已收到响应，但未按预期回复 OK'
          const label = value.source === 'dsh' ? `${value.provider} / ${value.model}` : `${value.model} · ${value.keyCount} 个 Key`
          setTestResult(`${label} · ${value.elapsedMs} ms\n${reply}`)
        })
      }

      // Bind read actions to the saved target, never unsaved form fields.
      const expectedStore = data?.settings.store
      const expectedCommand = data?.settings.command
      function testConnection() {
        if (draft.pathBase || requests.current.connection) return
        cancelRead('connection')
        setConnection('')
        return request('connection', 'test-connection', { expectedStore, expectedCommand }, ({ summary, elapsedMs }) => {
          setConnection(`连接正常 · 有效记忆 ${summary.active} 条 · ${elapsedMs} ms`)
        })
      }

      // Proposals are slow. Health only runs on demand, never on the status timer.
      const loadHealth = useCallback(() => request('health', 'health', { quick: true, expectedStore, expectedCommand }, setHealth), [request, expectedStore, expectedCommand])
      const loadProposals = () => request('health', 'health', { quick: false, expectedStore, expectedCommand }, setHealth)

      useEffect(() => {
        if (tab === 'health' && health === null) loadHealth()
      }, [tab, health, loadHealth])

      function clearDistillFeedback() {
        setDistillResult('')
        setErrors((state) => ({ ...state, distill: '' }))
      }

      function distill() {
        if (distillBlock || requests.current.distill || requests.current.write || !sameTarget(target.current, data.status)) return
        clearDistillFeedback()
        const { store, command } = data.status
        return request('distill', 'distill', { max: 3, expectedStore: store, expectedCommand: command, expectedRoute: expectedRoute(data.settings) }, (value) => {
          if (!sameTarget(target.current, data.status)) {
            setDistillResult(`整理请求已完成，目标为之前的记忆库：${store}`)
            return
          }
          if ((value.count ?? 0) === 0) {
            setDistillResult('没有可整理的会话。待确认建议不在整理队列中。')
          } else {
            setDistillResult(`已处理 ${value.count} 个任务（${value.elapsedMs} ms）`)
          }
          load()
        })
      }

      const openDocs = useCallback(() => {
        const url = String(form?.docsUrl ?? '').trim()
        if (!/^https?:\/\//i.test(url)) {
          flash('文档地址必须是 http(s) URL', true)
          return
        }
        window.open(url, '_blank', 'noopener,noreferrer')
      }, [flash, form])

      const statusError = errors.status ? h('div', { className: 'am-notice am-error', role: 'alert' },
        errors.status, data ? ' 仍显示上次读取的数据。' : '',
        h('button', { type: 'button', className: 'am-btn', disabled: !!busy.status, onClick: refresh }, busy.status ? '重试中…' : '重试')) : null
      if (!form || !data) {
        return h('div', { className: 'am-root' },
          h('div', { className: 'am-card' },
            h('h2', { className: 'am-title' }, statusError ? '记忆状态暂不可用' : '正在读取记忆状态…'),
            statusError ?? h('progress', { 'aria-label': '读取记忆状态' })))
      }

      const distillBlock = draft.pathBase ? '路径尚未保存。请先在“设置”页保存或撤销路径修改。'
        : saveFields.model.some(key => Object.hasOwn(draft, key))
        ? '模型设置尚未保存。请先在“模型”页保存或恢复原选择。'
        : distillDisabledReason(data, busy, errors.status)
      const feedback = (errors.distill || distillResult) ? h('div', {
        className: errors.distill ? 'am-notice am-error' : 'am-notice', role: errors.distill ? 'alert' : 'status',
      }, errors.distill || distillResult,
      h('button', { type: 'button', className: 'am-btn ghost', onClick: clearDistillFeedback }, '关闭提示')) : null
      const active = tab
      const showError = group => errors[group] ? h('div', { key: group, className: 'am-notice am-error', role: 'alert' }, errors[group],
        h('button', { type: 'button', className: 'am-btn ghost', onClick: () => setErrors((state) => ({ ...state, [group]: '' })) }, '关闭提示')) : null
      return h('div', { className: 'am-root' },
        h('header', { className: 'am-heading' },
          h('div', { className: 'am-identity' },
            h('span', { className: 'am-mark' }, icon('memory', 21)),
            h('h2', { className: 'am-title' }, '长期记忆'),
            h(Badge, { on: data.settings.enabled && !errors.status }, errors.status ? '状态待刷新' : data.settings.enabled ? '自动召回已开启' : '自动召回已关闭')),
          h('button', { type: 'button', className: 'am-btn ghost', disabled: !!busy.status, onClick: refresh },
            icon('refresh', 15), busy.status === 'status' ? '刷新中…' : '刷新状态')),
        h('nav', { className: 'am-tabs', 'aria-label': '记忆面板' },
          [['overview', '概览'], ['health', '体检'], ['recall', '召回'], ['model', '模型'], ['settings', '设置'], ['docs', '文档']].map(([id, label]) =>
            h('button', { key: id, type: 'button', className: 'am-tab', 'aria-current': active === id ? 'page' : undefined,
                'data-active': active === id ? 'true' : 'false', onClick: () => {
                  setTab(id)
                  if (id === 'model') loadModels()
                } }, icon(id), label))),
        Object.keys(draft).length > 0 ? h('div', { className: 'am-note' }, '有未保存的更改。刷新会保留草稿，测试使用已保存的设置。') : null,
        statusError,
        h('div', { role: 'status' }, notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null),
        active !== 'overview' ? feedback : null,
        showError('write'),
        active === 'model' ? ['model', 'catalog'].map(showError) : null,
        active === 'health' ? showError('health') : null,
        active === 'overview' ? h(Overview, {
          data, form, busy, searchId: validation.prefix + '-search', distillBlock, feedback, onDistill: distill, onTestRecall: testRecall,
          recallQuery: query, setRecallQuery: changeQuery, recallResult, searchError: showError('recall'),
        }) : null,
        active === 'health' ? h(HealthTab, { health, loading: !!busy.health, onReload: loadHealth, onProposals: loadProposals }) : null,
        active === 'recall' ? h(RecallTab, { form, update, onSave: save, busy, validation }) : null,
        active === 'model' ? h(ModelTab, {
          data, form, update: updateModel, catalog, reload: loadModels, onSave: save, onTestModel: testModel,
          onAddKey: () => changeKey('key-add', { key: keyValue, label: keyLabel }),
          onRemoveKey: (id) => changeKey('key-remove', { id }),
          keyValue, setKeyValue, keyLabel, setKeyLabel, busy, testResult, reuse, setReuse, conflict, discardModel,
        }) : null,
        active === 'settings' ? h(SettingsTab, {
          form, update, onSave: save, busy, discardPaths, onConnect: testConnection, connection, connectionError: errors.connection, validation,
        }) : null,
        active === 'docs' ? h(DocsTab, { form, update, onSave: save, onOpenDocs: openDocs, busy }) : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyle()
        const rpc = post
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'agent-memory',
          order: 5,
          label: '记忆',
          inject: () => ({ rpc }),
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'agent-memory',
          order: 7,
          label: '记忆',
        }, SidePanelEntry))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'agent-memory',
          inject: () => ({ rpc }),
        }, Panel))
      },
    }
  },
})
