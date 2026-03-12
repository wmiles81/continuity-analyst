import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import type { ContinuityData, TrackedCharacter, ContinuityFlag } from '../services/continuityAnalyzer';

/**
 * Provides the Character Review sidebar webview.
 * Reads characters from .continuity/characters.json in the workspace.
 * Supports both the old seed format and the new tracked-attribute format.
 */
export class CharacterPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'continuityEngine.characterPanel';

    private _view?: vscode.WebviewView;

    constructor(
        private readonly _extensionUri: vscode.Uri,
    ) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this._view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        this._loadAndRender();
    }

    public refresh(): void {
        this._loadAndRender();
    }

    private _loadAndRender(): void {
        try {
            const wsFolder = vscode.workspace.workspaceFolders?.[0];
            if (!wsFolder) {
                this._renderError('No workspace folder open.');
                return;
            }

            const jsonPath = path.join(wsFolder.uri.fsPath, '.continuity', 'characters.json');
            if (!fs.existsSync(jsonPath)) {
                this._renderError('No .continuity/characters.json found in workspace.');
                return;
            }

            const raw = fs.readFileSync(jsonPath, 'utf-8');
            let parsed: ContinuityData;
            try {
                parsed = JSON.parse(raw) as ContinuityData;
            } catch {
                this._renderError('characters.json contains invalid JSON.');
                return;
            }

            if (!Array.isArray(parsed.characters)) {
                this._renderError('characters.json has no "characters" array.');
                return;
            }

            this._renderHtml(parsed);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this._renderError(`Error loading characters: ${msg}`);
        }
    }

    private _renderError(message: string): void {
        if (!this._view) { return; }
        this._view.webview.html = `<!DOCTYPE html><html><head><style>${this._getStyles()}</style></head>
<body><div class="status error">❌ ${this._esc(message)}</div></body></html>`;
    }

    private _renderHtml(data: ContinuityData): void {
        if (!this._view) { return; }

        const chars = data.characters;
        const totalFlags = chars.reduce((sum, c) => sum + (c.flags?.length ?? 0), 0);
        const progress = data.analysisProgress;

        const cards = chars.map(c => this._buildCard(c)).join('\n');

        const progressHtml = progress && progress.totalChapters > 0
            ? `<div class="progress-bar"><div class="progress-fill" style="width:${Math.round((progress.lastChapter / progress.totalChapters) * 100)}%"></div></div>
               <span class="status info">Ch ${progress.lastChapter}/${progress.totalChapters}</span>`
            : '';

        const flagsHtml = totalFlags > 0
            ? `<span class="status warn">⚠️ ${totalFlags} flag${totalFlags !== 1 ? 's' : ''}</span>`
            : '';

        this._view.webview.html = /*html*/`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>${this._getStyles()}</style>
</head>
<body>
    <div class="header">
        <span class="status info">${chars.length} characters</span>
        ${flagsHtml}
    </div>
    ${progressHtml}
    <input type="text" id="charSearch" class="search-input" placeholder="Search characters…"/>
    <div id="charList">
        ${cards}
    </div>
    <script>
        document.getElementById('charSearch').addEventListener('input', (e) => {
            const q = e.target.value.toLowerCase();
            document.querySelectorAll('.char-card').forEach(card => {
                const name = card.dataset.name.toLowerCase();
                card.style.display = name.includes(q) ? '' : 'none';
            });
        });

        document.querySelectorAll('.char-card .card-header').forEach(header => {
            header.addEventListener('click', () => {
                const card = header.parentElement;
                card.classList.toggle('expanded');
            });
        });
    </script>
</body>
</html>`;
    }

    private _buildCard(c: TrackedCharacter): string {
        const roleClass = c.role.toLowerCase().includes('antagonist') ? 'role-antag'
            : c.role.toLowerCase().includes('protagonist') || c.role.toLowerCase().includes('heroine') || c.role.toLowerCase().includes('love') ? 'role-protag'
            : 'role-support';

        const flagCount = c.flags?.length ?? 0;
        const flagBadge = flagCount > 0
            ? `<span class="flag-badge">⚠️ ${flagCount}</span>`
            : '';

        // Build attributes section
        const attrs = c.attributes ?? {};
        const attrEntries = Object.entries(attrs);
        let attrsHtml = '';

        if (attrEntries.length > 0) {
            const rows = attrEntries.map(([key, tracked]) => {
                const label = key.replace(/_/g, ' ');
                const historyCount = tracked.history?.length ?? 0;
                const historyBadge = historyCount > 1
                    ? `<span class="history-badge" title="Seen in ${historyCount} chapters">×${historyCount}</span>`
                    : '';
                return `<tr>
                    <td>${this._esc(label)}</td>
                    <td>${this._esc(tracked.value)} ${historyBadge}
                        <span class="first-seen">ch.${tracked.firstSeen}</span>
                    </td>
                </tr>`;
            }).join('');
            attrsHtml = `<div class="detail-section"><div class="detail-label">Attributes</div><table class="detail-table">${rows}</table></div>`;
        } else {
            attrsHtml = '<div class="detail-section"><div class="detail-label">Attributes</div><div class="detail-empty">No attributes tracked yet</div></div>';
        }

        // Build flags section
        let flagsHtml = '';
        if (flagCount > 0) {
            const flagRows = (c.flags as ContinuityFlag[]).map(f => {
                const icon = f.severity === 'error' ? '🔴' : '🟡';
                const label = f.attribute.replace(/_/g, ' ');
                return `<div class="flag-item ${f.severity}">
                    <span class="flag-icon">${icon}</span>
                    <div class="flag-detail">
                        <strong>${this._esc(label)}</strong>: "${this._esc(f.previous)}" → "${this._esc(f.current)}"
                        <div class="flag-meta">Ch.${f.previousChapter} → Ch.${f.chapter}</div>
                        ${f.quote ? `<div class="flag-quote">"${this._esc(f.quote)}"</div>` : ''}
                    </div>
                </div>`;
            }).join('');
            flagsHtml = `<div class="detail-section"><div class="detail-label">⚠️ Continuity Flags</div>${flagRows}</div>`;
        }

        return `<div class="char-card ${flagCount > 0 ? 'has-flags' : ''}" data-name="${this._esc(c.name)}">
            <div class="card-header">
                <div class="card-title">
                    <span class="role-dot ${roleClass}"></span>
                    <span class="char-name">${this._esc(c.name)}</span>
                    ${flagBadge}
                </div>
                <div class="card-role">${this._esc(c.role)}</div>
            </div>
            <div class="card-body">
                ${attrsHtml}
                ${flagsHtml}
            </div>
        </div>`;
    }

    private _esc(str: string): string {
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    private _getStyles(): string {
        return /*css*/`
* { margin:0; padding:0; box-sizing:border-box; }
body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    padding: 8px;
}
.header { display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; }
.search-input {
    width:100%; padding:5px 8px; margin-bottom:8px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px; font-size: var(--vscode-font-size);
    font-family: var(--vscode-font-family); outline:none;
}
.search-input:focus { border-color: var(--vscode-focusBorder); }
.search-input::placeholder { color: var(--vscode-input-placeholderForeground); }

/* Progress bar */
.progress-bar {
    width:100%; height:3px; border-radius:2px; margin-bottom:6px;
    background: var(--vscode-progressBar-background, rgba(255,255,255,0.1));
    overflow: hidden;
}
.progress-fill {
    height:100%; border-radius:2px;
    background: var(--vscode-progressBar-background, #0078d4);
    transition: width 0.3s ease;
}

/* Cards */
.char-card {
    border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.08));
    border-radius: 4px; margin-bottom: 6px; overflow:hidden;
    background: var(--vscode-editor-background);
}
.char-card.has-flags {
    border-left: 3px solid var(--vscode-editorWarning-foreground, #ff9800);
}
.card-header {
    padding: 6px 8px; cursor:pointer;
    display: flex; flex-direction:column; gap:2px;
}
.card-header:hover { background: var(--vscode-list-hoverBackground); }
.card-title { display:flex; align-items:center; gap:6px; }
.char-name { font-weight:600; font-size:12px; }
.card-role { font-size:10px; color: var(--vscode-descriptionForeground); padding-left:14px; }

/* Role dots */
.role-dot { width:8px; height:8px; border-radius:50%; flex-shrink:0; }
.role-protag { background: #4caf50; }
.role-antag { background: #f44336; }
.role-support { background: #2196f3; }

.flag-badge {
    font-size:10px; padding:1px 5px; border-radius:3px; margin-left:auto;
    background: rgba(255,152,0,0.15); color: var(--vscode-editorWarning-foreground, #ff9800);
    font-weight:600;
}
.history-badge {
    font-size:9px; padding:0 3px; border-radius:2px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    font-weight:600; margin-left:4px;
}
.first-seen {
    font-size:9px; color: var(--vscode-descriptionForeground);
    margin-left:4px;
}

/* Expandable body */
.card-body { display:none; padding:0 8px 8px; }
.char-card.expanded .card-body { display:block; }

.detail-section { margin-top:6px; }
.detail-label {
    font-size:10px; font-weight:600; text-transform:uppercase;
    letter-spacing:0.5px; color: var(--vscode-descriptionForeground);
    margin-bottom:3px;
}
.detail-empty {
    font-size:11px; color: var(--vscode-descriptionForeground);
    font-style:italic; padding:2px 0;
}
.detail-table { width:100%; font-size:11px; border-collapse:collapse; }
.detail-table td {
    padding:2px 4px; vertical-align:top;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.04));
}
.detail-table td:first-child {
    width:30%; font-weight:600; white-space:nowrap;
    color: var(--vscode-descriptionForeground);
}

/* Flags */
.flag-item {
    display:flex; gap:6px; padding:4px 0;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.04));
    font-size:11px;
}
.flag-icon { flex-shrink:0; font-size:10px; margin-top:2px; }
.flag-detail { flex:1; }
.flag-meta { font-size:9px; color: var(--vscode-descriptionForeground); margin-top:1px; }
.flag-quote { font-size:10px; font-style:italic; color: var(--vscode-descriptionForeground); margin-top:2px; }

.status { font-size:11px; padding:2px 0; }
.status.info { color: var(--vscode-descriptionForeground); }
.status.warn { color: var(--vscode-editorWarning-foreground, #ff9800); }
.status.error { color: var(--vscode-editorError-foreground, #f44336); }
`;
    }
}
