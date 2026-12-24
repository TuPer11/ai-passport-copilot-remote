'use strict';

// Runs in the VS Code workbench renderer. Keep all selectors and UI actions here.
function chatPage(action = 'snapshot', args = {}) {
    const visible = element => element?.isConnected && element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible';
    const enabled = element => visible(element) && !element.disabled &&
        !element.closest('.disabled,[aria-disabled="true"]');
    const all = (element, selector) => Array.from(element.querySelectorAll(selector));
    const label = element => (element?.getAttribute('aria-label') || element?.textContent || '').trim();
    // Button accessibility labels can be longer tooltips with a keyboard shortcut.
    const buttonLabel = element => element.textContent.trim() || label(element).replace(/\s+\([^()]+\)$/, '');
    const identity = globalThis.__aiPassportIdentity ??= {
        ids: new WeakMap(), prefix: `${Date.now()}-${Math.random()}`, next: 0,
    };
    const id = element => {
        if (!element) return '';
        if (!identity.ids.has(element)) identity.ids.set(element, `${identity.prefix}-${++identity.next}`);
        return identity.ids.get(element);
    };
    const panels = all(document, '.interactive-session').filter(panel =>
        visible(panel) && !panel.closest('.agent-session-hover,.monaco-hover') &&
        visible(panel.querySelector('.interactive-input-part')));
    const panel = panels.find(item => item.contains(document.activeElement)) ??
        panels.find(item => id(item) === args.panel) ?? (panels.length === 1 ? panels[0] : null);
    if (!panel) return null;
    const input = panel.querySelector('.interactive-input-part');
    const editor = input.querySelector('.chat-editor-container .monaco-editor');
    const editorInput = editor?.querySelector('textarea.inputarea,.native-edit-context');
    const session = editor?.getAttribute('data-uri') ?? '';
    const rowIndex = row => row?.closest('.monaco-list-row')?.getAttribute('data-index');
    const compareRows = (a, b) => rowIndex(a) != null && rowIndex(b) != null ? rowIndex(a) - rowIndex(b) :
        a.getBoundingClientRect().top - b.getBoundingClientRect().top;
    const latestRow = selector => all(panel, `.interactive-list ${selector}`).filter(visible).sort(compareRows).at(-1);
    const request = latestRow('.interactive-request:not(.pending-request)');
    const response = latestRow('.interactive-response');
    const rowKey = row => rowIndex(row) ?? id(row);
    const turn = request ? `${rowKey(request)}:${(request.querySelector('.value')?.innerText ?? '').slice(0, 160)}` :
        `response:${rowKey(response)}`;
    const stop = input.querySelector('.chat-execute-toolbar .codicon-stop-circle');
    const currentResponse = response && (!request || compareRows(response, request) >= 0) ? response : null;
    const running = enabled(stop) || !!currentResponse?.classList.contains('chat-response-loading');
    const carousel = input.querySelector('.chat-tool-confirmation-carousel');
    const cards = [
        ...all(input, '.chat-tool-confirmation-carousel .chat-confirmation-widget2:not(.chat-plan-review)'),
        ...(currentResponse ? all(currentResponse,
            '.chat-tool-invocation-part .chat-confirmation-widget2:not(.chat-plan-review)') : []),
    ];
    const allowLabels = /^(allow(?: once| and review once)?|允许(?:一次|并审查一次|并审核一次|并评审一次)?|仅允许一次)$/i;
    const denyLabels = /^(skip(?: results)?|deny|proceed without (?:running this tool|executing this command)|跳过(?:结果)?|拒绝|不运行此工具而继续|继续而不运行此工具)$/i;
    const buttonSelector = '.chat-confirmation-widget-buttons .monaco-button:not(.monaco-dropdown-button)';
    const card = cards.find(item => visible(item) && all(item, buttonSelector).some(enabled));
    const buttons = card ? all(card, buttonSelector).filter(enabled) : [];
    const allow = buttons.find(button => !button.classList.contains('secondary') && allowLabels.test(buttonLabel(button)));
    const deny = buttons.find(button => button.classList.contains('secondary') && denyLabels.test(buttonLabel(button)));
    const summary = [label(card?.querySelector('.chat-confirmation-widget-title .chat-title')) ||
        label(carousel?.querySelector('.chat-tool-carousel-collapsed-title')),
    card?.querySelector('.chat-confirmation-widget-message')?.innerText?.trim()].filter(Boolean).join('\n');
    const waiting = !!card || (visible(carousel) && !!carousel.querySelector('.chat-tool-carousel-content > *'));
    const approval = waiting ? {
        key: [session, id(card || carousel), id(allow), id(deny)].join('|'),
        text: summary.slice(0, 420) || '请在 VS Code 查看工具审批',
        actionable: !!(allow && deny),
    } : null;

    const editsArea = input.querySelector('.chat-editing-session .chat-editing-session-container');
    const editButtons = editsArea ? all(editsArea,
        '.chat-editing-session-actions .monaco-button,.chat-editing-session-actions .action-label').filter(enabled) : [];
    const keep = editButtons.find(button => /^(keep|保留)$/i.test(buttonLabel(button)) ||
        button.classList.contains('codicon-check'));
    const undo = editButtons.find(button => /^(undo|撤消|撤销)$/i.test(buttonLabel(button)) ||
        button.classList.contains('codicon-discard'));
    const editsText = editsArea?.querySelector('.working-set-title')?.innerText?.trim() ?? '';
    const edits = !waiting && !running && keep && undo && editsText ? {
        key: `${session}:${id(keep)}:${id(undo)}`, text: editsText.slice(0, 160),
        count: Number(editsText.match(/\d+/)?.[0]) || 1,
    } : null;

    const draftLines = () => all(editor ?? input, '.view-lines .view-line')
        .map(line => line.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const draftMatches = text => {
        let offset = 0;
        for (const line of draftLines()) {
            if (text[offset] === ' ') offset++;
            if (!text.startsWith(line, offset)) return false;
            offset += line.length;
        }
        return offset === text.length;
    };
    const modal = () => all(document, '.monaco-dialog-box,.quick-input-widget').some(visible);

    if (action !== 'snapshot') {
        if (id(panel) !== args.panel || modal()) return false;
        if (action === 'approve') {
            if (!approval || approval.key !== args.key || approval.text !== args.text || !approval.actionable ||
                typeof args.allow !== 'boolean') return false;
            (args.allow ? allow : deny).click();
            return true;
        }
        if (action === 'edit') {
            if (!edits || edits.key !== args.key || edits.text !== args.text || turn !== args.turn) return false;
            (args.allow ? keep : undo).click();
            return true;
        }
        if (action === 'stop' && enabled(stop) && turn === args.turn) {
            stop.click();
            return true;
        }
        if (waiting || running || turn !== args.turn || session !== args.session || !visible(editorInput)) return false;
        if (action === 'focusPrompt' && !draftLines().length) {
            editorInput.focus();
            return document.activeElement === editorInput;
        }
        if (action === 'pastePrompt' && document.activeElement === editorInput && !draftLines().length) {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', args.text);
            editorInput.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            return true;
        }
        if (action === 'sendPrompt' && document.activeElement === editorInput && draftMatches(args.text)) {
            const send = input.querySelector('.chat-submit-button .action-label');
            if (enabled(send)) {
                send.click();
                return true;
            }
        }
        return false;
    }

    // Extract only assistant markdown in the current response, outside tool/thinking UI.
    const reply = currentResponse ? all(currentResponse, '.value .rendered-markdown').filter(element =>
        visible(element) && !element.closest('.chat-tool-invocation-part,.chat-thinking-box,' +
            '.chat-notification-widget,.chat-confirmation-widget-container,.chat-plan-review-container') &&
        !element.parentElement.closest('.rendered-markdown')).map(element => element.innerText.trim())
        .filter(Boolean).join('\n\n') : '';
    const error = !!currentResponse?.querySelector('.chat-notification-widget > .chat-error-codicon');
    return { panel: id(panel), session, turn, approval, edits, reply,
        state: waiting || running ? 'busy' : error ? 'error' : currentResponse ? 'done' : 'idle' };
}

module.exports = { chatPage };
