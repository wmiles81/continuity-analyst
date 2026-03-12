import * as vscode from 'vscode';
import { fetchModels, formatPrice, OpenRouterModel } from '../services/openRouterModels';

export class ModelPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'continuityEngine.modelPanel';

    private _view?: vscode.WebviewView;
    private _models: OpenRouterModel[] = [];
    private _selectedModelId: string = '';

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _secrets: vscode.SecretStorage,
        private readonly _globalState: vscode.Memento,
    ) {
        this._selectedModelId = this._globalState.get<string>('selectedModelId', '');
    }

    public getSelectedModelId(): string {
        return this._selectedModelId;
    }

    public async getApiKey(): Promise<string> {
        return (await this._secrets.get('openRouterApiKey')) ?? '';
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this._view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this._getLoadingHtml();

        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'saveApiKey': {
                    await this._secrets.store('openRouterApiKey', message.key);
                    this._postMessage({ type: 'apiKeySaved' });
                    await this._loadModels();
                    break;
                }
                case 'selectModel': {
                    this._selectedModelId = message.modelId;
                    await this._globalState.update('selectedModelId', message.modelId);
                    break;
                }
                case 'refreshModels': {
                    await this._loadModels();
                    break;
                }
            }
        });

        this._loadModels();
    }

    public async refresh(): Promise<void> {
        await this._loadModels();
    }

    private async _loadModels(): Promise<void> {
        this._postMessage({ type: 'loadingModels' });
        try {
            this._models = await fetchModels();
            const apiKey = await this.getApiKey();
            this._updateWebview(apiKey);
        } catch (err: unknown) {
            const errMsg = err instanceof Error ? err.message : String(err);
            this._postMessage({ type: 'error', message: errMsg });
        }
    }

    private _postMessage(message: unknown): void {
        this._view?.webview.postMessage(message);
    }

    private _updateWebview(apiKey: string): void {
        if (!this._view) { return; }
        this._view.webview.html = this._getHtml(apiKey);
    }

    private _esc(str: string): string {
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    private _getLoadingHtml(): string {
        return `<!DOCTYPE html><html><head><style>${this._getStyles()}</style></head>
<body><div class="section"><div class="status loading">Loading models…</div></div></body></html>`;
    }

    private _buildModelRows(): string {
        return this._models.map(m => {
            const sel = m.id === this._selectedModelId ? ' selected' : '';
            const toolsClass = m.supportsTools ? ' tools' : '';
            const pIn = formatPrice(m.promptPricePer1M);
            const pOut = formatPrice(m.completionPricePer1M);
            return `<div class="model-row${sel}" data-id="${this._esc(m.id)}">
                <span class="model-name${toolsClass}">${this._esc(m.name)}</span>
                <span class="model-meta">
                    <span class="model-price">${pIn}/${pOut}</span>
                </span>
            </div>`;
        }).join('\n');
    }

    private _getHtml(apiKey: string): string {
        const maskedKey = apiKey ? '•'.repeat(Math.min(apiKey.length, 20)) : '';
        const hasKey = apiKey.length > 0;
        const rows = this._buildModelRows();
        const count = this._models.length;

        return /*html*/`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>${this._getStyles()}</style>
</head>
<body>
    <div class="section">
        <label class="section-label">🔑 OpenRouter API Key</label>
        <div class="key-row">
            <input type="password" id="apiKeyInput" class="key-input"
                placeholder="${hasKey ? maskedKey : 'Paste your API key…'}" autocomplete="off"/>
            <button id="saveKeyBtn" class="btn">Save</button>
        </div>
        <div id="keyStatus" class="status ${hasKey ? 'success' : 'warning'}">
            ${hasKey ? '✅ Key saved' : '⚠️ No key configured'}
        </div>
    </div>

    <div class="section">
        <div class="section-header">
            <label class="section-label">🤖 Model</label>
            <button id="refreshBtn" class="btn btn-icon" title="Refresh models">↻</button>
        </div>
        <input type="text" id="modelSearch" class="key-input" placeholder="Search models…"/>
        <div id="modelList" class="model-list">
            ${rows}
        </div>
        <div class="status info">${count} models available</div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        document.getElementById('saveKeyBtn').addEventListener('click', () => {
            const input = document.getElementById('apiKeyInput');
            const key = input.value.trim();
            if (!key) return;
            vscode.postMessage({ type: 'saveApiKey', key });
            input.value = '';
        });

        document.getElementById('apiKeyInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') document.getElementById('saveKeyBtn').click();
        });

        document.getElementById('refreshBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'refreshModels' });
        });

        // Model row click selection
        document.getElementById('modelList').addEventListener('click', (e) => {
            const row = e.target.closest('.model-row');
            if (!row) return;
            document.querySelectorAll('.model-row.selected').forEach(r => r.classList.remove('selected'));
            row.classList.add('selected');
            vscode.postMessage({ type: 'selectModel', modelId: row.dataset.id });
        });

        // Search filter
        document.getElementById('modelSearch').addEventListener('input', (e) => {
            const q = e.target.value.toLowerCase();
            document.querySelectorAll('.model-row').forEach(row => {
                const name = row.querySelector('.model-name').textContent.toLowerCase();
                row.style.display = name.includes(q) ? '' : 'none';
            });
        });

        window.addEventListener('message', (event) => {
            const msg = event.data;
            const ks = document.getElementById('keyStatus');
            if (msg.type === 'apiKeySaved') {
                ks.className = 'status success';
                ks.textContent = '✅ Key saved';
            } else if (msg.type === 'error') {
                ks.className = 'status error';
                ks.textContent = '❌ ' + msg.message;
            }
        });
    </script>
</body>
</html>`;
    }

    private _getStyles(): string {
        return /*css*/`
* { margin:0; padding:0; box-sizing:border-box; }
body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    padding: 12px;
}
.section { margin-bottom: 16px; }
.section-header {
    display: flex; align-items: center;
    justify-content: space-between; margin-bottom: 6px;
}
.section-label {
    display: block; font-weight: 600; margin-bottom: 6px;
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px;
    color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground));
}
.section-header .section-label { margin-bottom: 0; }
.key-row { display: flex; gap: 6px; margin-bottom: 6px; }
.key-input {
    flex: 1; padding: 5px 8px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
    font-size: var(--vscode-font-size);
    font-family: var(--vscode-font-family);
    outline: none; width: 100%;
}
.key-input:focus { border-color: var(--vscode-focusBorder); }
.key-input::placeholder { color: var(--vscode-input-placeholderForeground); }
.btn {
    padding: 5px 10px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none; border-radius: 3px; cursor: pointer;
    font-size: var(--vscode-font-size);
    font-family: var(--vscode-font-family);
    white-space: nowrap;
}
.btn:hover { background: var(--vscode-button-hoverBackground); }
.btn-icon {
    padding: 2px 6px; font-size: 14px;
    background: transparent; color: var(--vscode-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
}
.btn-icon:hover { background: var(--vscode-list-hoverBackground); }

/* Custom model list */
.model-list {
    max-height: 400px; overflow-y: auto;
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px; margin-top: 6px;
    background: var(--vscode-input-background);
}
.model-row {
    display: flex; align-items: center;
    justify-content: space-between;
    padding: 5px 8px; cursor: pointer;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.06));
}
.model-row:last-child { border-bottom: none; }
.model-row:hover { background: var(--vscode-list-hoverBackground); }
.model-row.selected {
    background: var(--vscode-list-activeSelectionBackground);
    color: var(--vscode-list-activeSelectionForeground);
}
.model-name {
    flex: 1; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap;
    font-size: 12px; margin-right: 6px;
}
.model-name.tools {
    color: #4ec965;
}
.model-meta {
    display: flex; align-items: center; gap: 6px;
    flex-shrink: 0;
}
.model-price {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
}
.model-row.selected .model-price {
    color: var(--vscode-list-activeSelectionForeground);
}

.status { font-size: 11px; margin-top: 4px; padding: 2px 0; }
.status.success { color: var(--vscode-testing-iconPassed, #4caf50); }
.status.warning { color: var(--vscode-editorWarning-foreground, #ff9800); }
.status.error { color: var(--vscode-editorError-foreground, #f44336); }
.status.info { color: var(--vscode-descriptionForeground); }
.status.loading { color: var(--vscode-descriptionForeground); font-style: italic; }
`;
    }
}
