// Load environment variables from .env file
import * as dotenv from 'dotenv';
dotenv.config();

// The module 'vscode' contains the VS Code extensibility API
import * as vscode from 'vscode';
import { ModelPanelProvider } from './panels/modelPanelProvider';
import { CharacterPanelProvider } from './panels/characterPanelProvider';
import { callAI } from './services/aiClient';
import { splitBookIntoChapters } from './services/chapterSplitter';
import { analyzeAllChapters } from './services/continuityAnalyzer';
import { generateContinuityReport } from './services/continuityReport';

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

    // Register the Character Review sidebar provider
    const characterProvider = new CharacterPanelProvider(context.extensionUri);
    const charPanelDisposable = vscode.window.registerWebviewViewProvider(
        CharacterPanelProvider.viewType,
        characterProvider,
    );
    context.subscriptions.push(charPanelDisposable);

    // Register Refresh Characters command
    const refreshCharsDisposable = vscode.commands.registerCommand(
        'continuity-engine.refreshCharacters',
        () => characterProvider.refresh(),
    );
    context.subscriptions.push(refreshCharsDisposable);

    // Output channel for AI responses
    const outputChannel = vscode.window.createOutputChannel('Continuity Engine');
    context.subscriptions.push(outputChannel);

    // Register Ask AI command
    const askAiDisposable = vscode.commands.registerCommand(
        'continuity-engine.askAI',
        async () => {
            const prompt = await vscode.window.showInputBox({
                prompt: 'Enter a prompt for the AI',
                placeHolder: 'e.g. Summarize this scene...',
            });
            if (!prompt) { return; }

            outputChannel.show(true);
            outputChannel.appendLine(`\n--- Prompt ---\n${prompt}\n`);

            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'Asking AI…' },
                async () => {
                    try {
                        const response = await callAI(prompt);
                        outputChannel.appendLine(`--- Response ---\n${response}\n`);
                    } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        outputChannel.appendLine(`--- Error ---\n${msg}\n`);
                        vscode.window.showErrorMessage(`AI Error: ${msg}`);
                    }
                },
            );
        },
    );
    context.subscriptions.push(askAiDisposable);

    // Register Split Book into Chapters command
    const splitDisposable = vscode.commands.registerCommand(
        'continuity-engine.splitChapters',
        async () => {
            // Prompt user to pick a markdown file
            const files = await vscode.window.showOpenDialog({
                canSelectMany: false,
                filters: { 'Markdown': ['md'] },
                openLabel: 'Select Book File',
            });
            if (!files || files.length === 0) { return; }

            const bookUri = files[0];

            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'Splitting chapters…' },
                async () => {
                    try {
                        const result = await splitBookIntoChapters(bookUri);
                        let msg = `Created ${result.chaptersCreated} chapter files in chapters/`;
                        if (result.errors.length > 0) {
                            msg += `\n⚠️ ${result.errors.length} issue(s): ${result.errors.join('; ')}`;
                        }
                        vscode.window.showInformationMessage(msg);
                    } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        vscode.window.showErrorMessage(`Split failed: ${msg}`);
                    }
                },
            );
        },
    );
    context.subscriptions.push(splitDisposable);

    // Register Analyze Chapters command
    const analyzeDisposable = vscode.commands.registerCommand(
        'continuity-engine.analyzeChapters',
        async () => {
            await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: 'Analyzing chapters for continuity…',
                    cancellable: true,
                },
                async (progress, token) => {
                    try {
                        const result = await analyzeAllChapters(progress, token);
                        if (result.chaptersAnalyzed === 0) {
                            vscode.window.showInformationMessage(
                                'All chapters already analyzed. Delete .continuity/characters.json to re-analyze.',
                            );
                        } else {
                            let msg = `Analyzed ${result.chaptersAnalyzed} chapter(s).`;
                            if (result.totalFlags > 0) {
                                msg += ` ⚠️ ${result.totalFlags} continuity flag(s) detected!`;
                            } else {
                                msg += ' ✅ No continuity issues found.';
                            }
                            vscode.window.showInformationMessage(msg);
                        }
                        // Refresh the character panel to show new data
                        characterProvider.refresh();
                    } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        vscode.window.showErrorMessage(`Analysis failed: ${msg}`);
                    }
                },
            );
        },
    );
    context.subscriptions.push(analyzeDisposable);

    // Register Generate Report command
    const reportDisposable = vscode.commands.registerCommand(
        'continuity-engine.generateReport',
        generateContinuityReport,
    );
    context.subscriptions.push(reportDisposable);

    // Auto-split book files on first encounter
    autoSplitIfNeeded();
}

/**
 * Scans the workspace for markdown book files containing chapter headings.
 * If a chapters/ folder doesn't already exist next to the book, auto-splits it.
 */
async function autoSplitIfNeeded(): Promise<void> {
    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) { return; }

    const fs = await import('fs');
    const path = await import('path');
    const wsPath = wsFolder.uri.fsPath;

    // Check if chapters/ already exists — if so, skip
    const chaptersDir = path.join(wsPath, 'chapters');
    if (fs.existsSync(chaptersDir)) { return; }

    // Find .md files in the workspace root (not in subdirectories)
    const entries = fs.readdirSync(wsPath);
    const mdFiles = entries.filter(f => f.endsWith('.md') && !f.startsWith('.'));

    // Quick-scan each file for chapter headings
    const chapterPattern = /^(?:#+\s+)?Chapter\s+[A-Za-z0-9-]+/im;

    for (const mdFile of mdFiles) {
        const fullPath = path.join(wsPath, mdFile);
        const stat = fs.statSync(fullPath);

        // Only consider files larger than 10KB (likely a full book, not notes)
        if (!stat.isFile() || stat.size < 10_000) { continue; }

        const content = fs.readFileSync(fullPath, 'utf-8');
        // Check if at least 3 chapter headings exist (confirms it's a book)
        const matches = content.match(/^(?:#+\s+)?Chapter\s+[A-Za-z0-9-]+/gim);
        if (!matches || matches.length < 3) { continue; }

        // Found a book! Auto-split it.
        const bookUri = vscode.Uri.file(fullPath);
        try {
            const result = await splitBookIntoChapters(bookUri);
            vscode.window.showInformationMessage(
                `Auto-split "${mdFile}" → ${result.chaptersCreated} chapters in chapters/`
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`Auto-split failed for ${mdFile}: ${msg}`);
        }

        // Only split the first book found
        break;
    }
}

// This method is called when your extension is deactivated
export function deactivate() {}

