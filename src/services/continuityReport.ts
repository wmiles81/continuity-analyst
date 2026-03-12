import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import type { ContinuityData, TrackedCharacter, ContinuityFlag } from './continuityAnalyzer';

/**
 * Generates a comprehensive Continuity Report in Markdown format.
 * The report is saved to .continuity/continuity-report.md and opened in the editor.
 */
export async function generateContinuityReport(): Promise<void> {
    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) {
        vscode.window.showErrorMessage('No workspace folder open.');
        return;
    }

    const wsPath = wsFolder.uri.fsPath;
    const jsonPath = path.join(wsPath, '.continuity', 'characters.json');

    if (!fs.existsSync(jsonPath)) {
        vscode.window.showErrorMessage(
            'No analysis data found. Run "Analyze Chapters" first.',
        );
        return;
    }

    let data: ContinuityData;
    try {
        data = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as ContinuityData;
    } catch {
        vscode.window.showErrorMessage('characters.json contains invalid JSON.');
        return;
    }

    const report = buildReport(data);
    const reportPath = path.join(wsPath, '.continuity', 'continuity-report.md');
    fs.writeFileSync(reportPath, report, 'utf-8');

    const doc = await vscode.workspace.openTextDocument(reportPath);
    await vscode.window.showTextDocument(doc, { preview: false });

    vscode.window.showInformationMessage(
        `Continuity report saved to .continuity/continuity-report.md`,
    );
}

// ─── Report Builder ──────────────────────────────────────────────

function buildReport(data: ContinuityData): string {
    const lines: string[] = [];
    const { characters, analysisProgress } = data;
    const now = new Date().toLocaleString();

    // Collect all flags across characters
    const allFlags: (ContinuityFlag & { character: string })[] = [];
    for (const c of characters) {
        for (const f of c.flags ?? []) {
            allFlags.push({ ...f, character: c.name });
        }
    }
    const errorFlags = allFlags.filter(f => f.severity === 'error');
    const warningFlags = allFlags.filter(f => f.severity === 'warning');

    // ── Header ───────────────────────────────────────────────────
    lines.push('# Continuity Report');
    lines.push('');
    lines.push(`**Generated:** ${now}`);
    lines.push(`**Chapters analyzed:** ${analysisProgress.lastChapter} of ${analysisProgress.totalChapters}`);
    lines.push(`**Characters tracked:** ${characters.length}`);
    lines.push(`**Total flags:** ${allFlags.length} (${errorFlags.length} errors, ${warningFlags.length} warnings)`);
    lines.push('');

    // ── Executive Summary ────────────────────────────────────────
    lines.push('---');
    lines.push('');
    lines.push('## Executive Summary');
    lines.push('');

    if (errorFlags.length > 0) {
        lines.push(`🔴 **${errorFlags.length} continuity error(s)** found — immutable attributes (eye color, hair color, height, etc.) changed between chapters without explanation.`);
        lines.push('');
    }
    if (warningFlags.length > 0) {
        lines.push(`🟡 **${warningFlags.length} continuity warning(s)** — mutable attributes (clothing, location, mood) changed. These may be intentional but are worth reviewing.`);
        lines.push('');
    }
    if (allFlags.length === 0) {
        lines.push('✅ **No continuity issues detected.** All tracked attributes are consistent across analyzed chapters.');
        lines.push('');
    }

    // Duplicate character detection
    const nameGroups = findPotentialDuplicates(characters);
    if (nameGroups.length > 0) {
        lines.push('### ⚠️ Potential Duplicate Characters');
        lines.push('');
        lines.push('The following characters may be the same person tracked under different names:');
        lines.push('');
        for (const group of nameGroups) {
            lines.push(`- **${group.join('** / **')}**`);
        }
        lines.push('');
    }

    // ── Continuity Errors ────────────────────────────────────────
    if (errorFlags.length > 0) {
        lines.push('---');
        lines.push('');
        lines.push('## 🔴 Continuity Errors');
        lines.push('');
        lines.push('These are **immutable attribute changes** that likely indicate a mistake in the manuscript.');
        lines.push('');
        lines.push('| Character | Attribute | Ch. | Previous | Current | Quote |');
        lines.push('|-----------|-----------|-----|----------|---------|-------|');
        for (const f of errorFlags) {
            const attr = f.attribute.replace(/_/g, ' ');
            const quote = f.quote ? `"${truncate(f.quote, 40)}"` : '—';
            lines.push(`| ${f.character} | ${attr} | ${f.previousChapter}→${f.chapter} | ${f.previous} | ${f.current} | ${quote} |`);
        }
        lines.push('');
    }

    // ── Continuity Warnings ──────────────────────────────────────
    if (warningFlags.length > 0) {
        lines.push('---');
        lines.push('');
        lines.push('## 🟡 Continuity Warnings');
        lines.push('');
        lines.push('These are **mutable attribute changes** that may be intentional but should be verified.');
        lines.push('');
        lines.push('| Character | Attribute | Ch. | Previous | Current | Quote |');
        lines.push('|-----------|-----------|-----|----------|---------|-------|');
        for (const f of warningFlags) {
            const attr = f.attribute.replace(/_/g, ' ');
            const quote = f.quote ? `"${truncate(f.quote, 40)}"` : '—';
            lines.push(`| ${f.character} | ${attr} | ${f.previousChapter}→${f.chapter} | ${f.previous} | ${f.current} | ${quote} |`);
        }
        lines.push('');
    }

    // ── Character Profiles ───────────────────────────────────────
    lines.push('---');
    lines.push('');
    lines.push('## Character Profiles');
    lines.push('');

    // Sort: most attributes first, then alphabetical
    const sorted = [...characters]
        .filter(c => Object.keys(c.attributes ?? {}).length > 0)
        .sort((a, b) => {
            const aCount = Object.keys(a.attributes ?? {}).length;
            const bCount = Object.keys(b.attributes ?? {}).length;
            return bCount - aCount || a.name.localeCompare(b.name);
        });

    for (const char of sorted) {
        const flagCount = char.flags?.length ?? 0;
        const flagLabel = flagCount > 0 ? ` — ⚠️ ${flagCount} flag(s)` : '';
        lines.push(`### ${char.name}${flagLabel}`);
        lines.push('');
        lines.push(`**Role:** ${char.role}`);
        if (char.aliases?.length > 0) {
            lines.push(`**Aliases:** ${char.aliases.join(', ')}`);
        }
        lines.push('');

        const attrs = Object.entries(char.attributes ?? {});
        if (attrs.length > 0) {
            lines.push('| Attribute | Value | First Seen | Observations |');
            lines.push('|-----------|-------|------------|--------------|');
            for (const [key, tracked] of attrs) {
                const label = key.replace(/_/g, ' ');
                const historyCount = tracked.history?.length ?? 0;
                lines.push(`| ${label} | ${tracked.value} | Ch. ${tracked.firstSeen} | ${historyCount} |`);
            }
            lines.push('');
        }

        // Character-specific flags
        if (flagCount > 0) {
            lines.push('<details>');
            lines.push(`<summary>View ${flagCount} flag(s)</summary>`);
            lines.push('');
            for (const f of char.flags as ContinuityFlag[]) {
                const icon = f.severity === 'error' ? '🔴' : '🟡';
                const attr = f.attribute.replace(/_/g, ' ');
                lines.push(`- ${icon} **${attr}**: "${f.previous}" → "${f.current}" (Ch.${f.previousChapter} → Ch.${f.chapter})`);
                if (f.quote) {
                    lines.push(`  > "${f.quote}"`);
                }
            }
            lines.push('');
            lines.push('</details>');
            lines.push('');
        }
    }

    // ── Characters with no attributes ────────────────────────────
    const empty = characters.filter(c => Object.keys(c.attributes ?? {}).length === 0);
    if (empty.length > 0) {
        lines.push('---');
        lines.push('');
        lines.push('## Characters Without Attributes');
        lines.push('');
        lines.push('These characters were seeded but no attributes were extracted from the text:');
        lines.push('');
        for (const c of empty) {
            lines.push(`- **${c.name}** — ${c.role}`);
        }
        lines.push('');
    }

    // ── Footer ───────────────────────────────────────────────────
    lines.push('---');
    lines.push('');
    lines.push('*Report generated by Continuity Engine*');
    lines.push('');

    return lines.join('\n');
}

// ─── Helpers ─────────────────────────────────────────────────────

function truncate(str: string, maxLen: number): string {
    if (str.length <= maxLen) { return str; }
    return str.slice(0, maxLen - 1) + '…';
}

/**
 * Detects potential duplicate characters based on shared name fragments.
 * e.g., "Ares" and "Ares Cavalieri" likely refer to the same person.
 */
function findPotentialDuplicates(characters: TrackedCharacter[]): string[][] {
    const groups: string[][] = [];
    const used = new Set<string>();

    for (let i = 0; i < characters.length; i++) {
        if (used.has(characters[i].name)) { continue; }
        const group: string[] = [characters[i].name];

        for (let j = i + 1; j < characters.length; j++) {
            if (used.has(characters[j].name)) { continue; }
            if (namesOverlap(characters[i].name, characters[j].name)) {
                group.push(characters[j].name);
                used.add(characters[j].name);
            }
        }

        if (group.length > 1) {
            groups.push(group);
            used.add(characters[i].name);
        }
    }

    return groups;
}

function namesOverlap(a: string, b: string): boolean {
    const aWords = a.toLowerCase().split(/\s+/);
    const bWords = b.toLowerCase().split(/\s+/);
    // Check if any significant word (>2 chars) appears in both names
    for (const word of aWords) {
        if (word.length > 2 && bWords.includes(word)) { return true; }
    }
    return false;
}
