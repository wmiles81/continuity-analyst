// Load environment variables from .env file
import * as dotenv from 'dotenv';
dotenv.config();

// The module 'vscode' contains the VS Code extensibility API
import * as vscode from 'vscode';
import { ModelPanelProvider } from './panels/modelPanelProvider';

// Singleton reference so other modules can access the panel provider
let _modelPanelProvider: ModelPanelProvider | undefined;

/** Returns the active ModelPanelProvider instance. */
export function getModelPanelProvider(): ModelPanelProvider | undefined {
    return _modelPanelProvider;
}

// This method is called when your extension is activated
export function activate(context: vscode.ExtensionContext) {

    console.log('Congratulations, your extension "continuity-engine" is now active!');

    // Register Hello World command
    const helloDisposable = vscode.commands.registerCommand('continuity-engine.helloWorld', () => {
        vscode.window.showInformationMessage('Hello World from Continuity Engine!');
    });
    context.subscriptions.push(helloDisposable);

    // Register the Model Panel sidebar provider
    _modelPanelProvider = new ModelPanelProvider(
        context.extensionUri,
        context.secrets,
        context.globalState,
    );
    const panelDisposable = vscode.window.registerWebviewViewProvider(
        ModelPanelProvider.viewType,
        _modelPanelProvider,
    );
    context.subscriptions.push(panelDisposable);

    // Register Refresh Models command
    const refreshDisposable = vscode.commands.registerCommand(
        'continuity-engine.refreshModels',
        () => _modelPanelProvider?.refresh(),
    );
    context.subscriptions.push(refreshDisposable);
}

// This method is called when your extension is deactivated
export function deactivate() {}

