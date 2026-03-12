import * as vscode from 'vscode';
import { fetchModels, formatPrice, OpenRouterModel } from '../services/openRouterModels';

/**
 * Provides the sidebar webview for AI model configuration.
 * Handles API key storage and model selection.
 */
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
        // Restore previously selected model
        this._selectedModelId = this._globalState.get<string>('selectedModelId', '');
    }

    /** Returns the currently selected model ID. */
    public getSelectedModelId(): string {
        return this._selectedModelId;
    }

    /** Returns the stored API key (or empty string if not set). */
    public async getApiKey(): Promise<string> {
        return (await this._secrets.get('openRouterApiKey')) ?? '';
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
        };

        webviewView.webview.html = this._getLoadingHtml();

        // Handle messages from the webview
        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'saveApiKey': {
                    await this._secrets.store('openRouterApiKey', message.key);
                    this._postMessage({ type: 'apiKeySaved' });
                    // Reload models after key is saved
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

        // Load models on panel open
        this._loadModels();
    }

    /** Triggers a refresh of the models list. */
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

    private _getLoadingHtml(): string {
        return /*html*/`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>${this._getStyles()}</style>
</head>
<body>
    <div class="section">
        <div class="status loading">Loading models…</div>
    </div>
</body>
</html>`;
    }

    private _getHtml(apiKey: string): string {
        const maskedKey = apiKey ? '•'.repeat(Math.min(apiKey.length, 20)) : '';
        const hasKey = apiKey.length > 0;
        const modelOptions = this._models.map(m => {
            const tools = m.supportsTools ? ' 🔧' : '';
            const priceIn = formatPrice(m.promptPricePer1M);
            const priceOut = formatPrice(m.completionPricePer1M);
            const selected = m.id === this._selectedModelId ? ' selected' : '';
            // The display name, tools tag, and pricing are all encoded into the option text
            // Pricing will be right-justified via CSS
            return `<option value="${this._escapeHtml(m.id)}"${selected}
                data-tools="${m.supportsTools ? '1' : '0'}"
                data-price-in="${this._escapeHtml(priceIn)}"
                data-price-out="${this._escapeHtml(priceOut)}"
                >${this._escapeHtml(m.name)}</option>`;
        }).join('\n');

        // Build the selected model detail row
        const selectedModel = this._models.find(m => m.id === this._selectedModelId);
        const detailHtml = selectedModel
            ? this._getModelDetailHtml(selectedModel)
            : '<div class="detail-empty">No model selected</div>';

        return /*html*/`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>${this._getStyles()}</style>
</head>
<body>
    <!-- API Key Section -->
    <div class="section">
        <label class="section-label">🔑 OpenRouter API Key</label>
        <div class="key-row">
            <input
                type="password"
                id="apiKeyInput"
                class="key-input"
                placeholder="${hasKey ? maskedKey : 'Paste your API key…'}"
                autocomplete="off"
            />
            <button id="saveKeyBtn" class="btn btn-primary">Save</button>
        </div>
        <div id="keyStatus" class="status ${hasKey ? 'success' : 'warning'}">
            ${hasKey ? '✅ Key saved' : '⚠️ No key configured'}
        </div>
    </div>

    <!-- Model Selection Section -->
    <div class="section">
        <div class="section-header">
            <label class="section-label">🤖 Model</label>
            <button id="refreshBtn" class="btn btn-icon" title="Refresh models">↻</button>
        </div>
        <select id="modelSelect" class="model-select">
            <option value="">— Select a model —</option>
            ${modelOptions}
        </select>
        <div id="modelDetail" class="model-detail">
            ${detailHtml}
        </div>
        <div class="status info">${this._models.length} models available</div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        // Save API key
        document.getElementById('saveKeyBtn').addEventListener('click', () => {
            const input = document.getElementById('apiKeyInput');
            const key = input.value.trim();
            if (!key) return;
            vscode.postMessage({ type: 'saveApiKey', key });
            input.value = '';
        });

        // Enter key to save
        document.getElementById('apiKeyInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                document.getElementById('saveKeyBtn').click();
            }
        });

        // Model selection
        document.getElementById('modelSelect').addEventListener('change', (e) => {
            const modelId = e.target.value;
            vscode.postMessage({ type: 'selectModel', modelId });
            updateDetail(e.target);
        });

        // Refresh button
        document.getElementById('refreshBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'refreshModels' });
        });

        // Handle messages from the extension
        window.addEventListener('message', (event) => {
            const msg = event.data;
            const keyStatus = document.getElementById('keyStatus');
            if (msg.type === 'apiKeySaved') {
                keyStatus.className = 'status success';
                keyStatus.textContent = '✅ Key saved';
            } else if (msg.type === 'loadingModels') {
                document.getElementById('modelDetail').innerHTML =
                    '<div class="detail-empty">Loading models…</div>';
            } else if (msg.type === 'error') {
                keyStatus.className = 'status error';
                keyStatus.textContent = '❌ ' + msg.message;
            }
        });

        function updateDetail(select) {
            const opt = select.selectedOptions[0];
            const detail = document.getElementById('modelDetail');
            if (!opt || !opt.value) {
                detail.innerHTML = '<div class="detail-empty">No model selected</div>';
                return;
            }
            const tools = opt.dataset.tools === '1';
            const priceIn = opt.dataset.priceIn;
            const priceOut = opt.dataset.priceOut;
            detail.innerHTML = \`
                <div class="detail-row">
                    <span class="detail-tags">
                        \${tools ? '<span class="tag tag-tools">🔧 tools</span>' : ''}
                    </span>
                    <span class="detail-price">\${priceIn}/\${priceOut}</span>
                </div>
            \`;
        }
    </script>
</body>
</html>`;
    }

    private _getModelDetailHtml(model: OpenRouterModel): string {
        const tools = model.supportsTools
            ? '<span class="tag tag-tools">🔧 tools</span>'
            : '';
        const priceIn = formatPrice(model.promptPricePer1M);
        const priceOut = formatPrice(model.completionPricePer1M);
        return `
            <div class="detail-row">
                <span class="detail-tags">${tools}</span>
                <span class="detail-price">${priceIn}/${priceOut}</span>
            </div>
        `;
    }

    private _getStyles(): string {
        return /*css*/`
            * {
                margin: 0;
                padding: 0;
                box-sizing: border-box;
            }
            body {
                font-family: var(--vscode-font-family);
                font-size: var(--vscode-font-size);
                color: var(--vscode-foreground);
                background: var(--vscode-sideBar-background);
                padding: 12px;
            }
            .section {
                margin-bottom: 16px;
            }
            .section-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin-bottom: 6px;
            }
            .section-label {
                display: block;
                font-weight: 600;
                margin-bottom: 6px;
                font-size: 11px;
                text-transform: uppercase;
                letter-spacing: 0.5px;
                color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground));
            }
            .section-header .section-label {
                margin-bottom: 0;
            }

            /* Key input row */
            .key-row {
                display: flex;
                gap: 6px;
                margin-bottom: 6px;
            }
            .key-input {
                flex: 1;
                padding: 5px 8px;
                background: var(--vscode-input-background);
                color: var(--vscode-input-foreground);
                border: 1px solid var(--vscode-input-border, transparent);
                border-radius: 3px;
                font-size: var(--vscode-font-size);
                font-family: var(--vscode-font-family);
                outline: none;
            }
            .key-input:focus {
                border-color: var(--vscode-focusBorder);
            }
            .key-input::placeholder {
                color: var(--vscode-input-placeholderForeground);
            }

            /* Buttons */
            .btn {
                padding: 5px 10px;
                background: var(--vscode-button-background);
                color: var(--vscode-button-foreground);
                border: none;
                border-radius: 3px;
                cursor: pointer;
                font-size: var(--vscode-font-size);
                font-family: var(--vscode-font-family);
                white-space: nowrap;
            }
            .btn:hover {
                background: var(--vscode-button-hoverBackground);
            }
            .btn-icon {
                padding: 2px 6px;
                font-size: 14px;
                background: transparent;
                color: var(--vscode-foreground);
                border: 1px solid var(--vscode-input-border, transparent);
            }
            .btn-icon:hover {
                background: var(--vscode-list-hoverBackground);
            }

            /* Model select */
            .model-select {
                width: 100%;
                padding: 5px 8px;
                background: var(--vscode-dropdown-background);
                color: var(--vscode-dropdown-foreground);
                border: 1px solid var(--vscode-dropdown-border, transparent);
                border-radius: 3px;
                font-size: var(--vscode-font-size);
                font-family: var(--vscode-font-family);
                outline: none;
                cursor: pointer;
            }
            .model-select:focus {
                border-color: var(--vscode-focusBorder);
            }

            /* Model detail row */
            .model-detail {
                margin-top: 6px;
                min-height: 24px;
            }
            .detail-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 4px 0;
            }
            .detail-tags {
                display: flex;
                gap: 4px;
            }
            .detail-price {
                font-family: var(--vscode-editor-font-family, monospace);
                font-size: 11px;
                color: var(--vscode-descriptionForeground);
                text-align: right;
            }
            .detail-empty {
                font-size: 11px;
                color: var(--vscode-descriptionForeground);
                font-style: italic;
                padding: 4px 0;
            }

            /* Tags */
            .tag {
                display: inline-block;
                padding: 1px 6px;
                border-radius: 3px;
                font-size: 10px;
                font-weight: 600;
            }
            .tag-tools {
                background: var(--vscode-badge-background);
                color: var(--vscode-badge-foreground);
            }

            /* Status messages */
            .status {
                font-size: 11px;
                margin-top: 4px;
                padding: 2px 0;
            }
            .status.success { color: var(--vscode-testing-iconPassed, #4caf50); }
            .status.warning { color: var(--vscode-editorWarning-foreground, #ff9800); }
            .status.error   { color: var(--vscode-editorError-foreground, #f44336); }
            .status.info    { color: var(--vscode-descriptionForeground); }
            .status.loading { color: var(--vscode-descriptionForeground); font-style: italic; }
        `;
    }

    private _escapeHtml(str: string): string {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
}
