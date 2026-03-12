import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Matches lines starting with optional markdown heading markers followed by "Chapter".
 * Captures the chapter identifier (digit or word) and optional title.
 *
 * Examples:
 *   ## Chapter 1: The Gilded Cage
 *   Chapter 17
 *   # Chapter One — The Beginning
 *   Chapter Twenty-Three: Finale
 */
const CHAPTER_HEADING = /^(?:#+\s+)?Chapter\s+([A-Za-z0-9-]+)(?:\s*[:\-–—]\s*(.*))?$/i;

/** Map of number words to digits (covers 1-50). */
const WORD_TO_NUM: Record<string, number> = (() => {
    const ones: Record<string, number> = {
        one: 1, two: 2, three: 3, four: 4, five: 5,
        six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
        eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
        sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    };
    const tens: Record<string, number> = {
        twenty: 20, thirty: 30, forty: 40, fifty: 50,
        sixty: 60, seventy: 70, eighty: 80, ninety: 90,
    };
    const map: Record<string, number> = { ...ones };
    for (const [tWord, tVal] of Object.entries(tens)) {
        map[tWord] = tVal;
        for (const [oWord, oVal] of Object.entries(ones)) {
            if (oVal <= 9) {
                map[`${tWord}-${oWord}`] = tVal + oVal;
            }
        }
    }
    return map;
})();

/**
 * Parses a chapter identifier string into a number.
 * Accepts digits ("17") or words ("one", "twenty-three").
 */
function parseChapterNumber(raw: string): number | null {
    // Try plain digits first
    const asNum = parseInt(raw, 10);
    if (!isNaN(asNum)) { return asNum; }
    // Try word lookup (case-insensitive)
    return WORD_TO_NUM[raw.toLowerCase()] ?? null;
}

interface SplitResult {
    chaptersCreated: number;
    outputFolder: string;
    errors: string[];
}

/**
 * Splits a full-book markdown file into individual chapter files.
 * Each chapter is written to a "chapters/" subfolder in the workspace.
 *
 * Detects headings like:
 *   ## Chapter 1: Title
 *   Chapter 17
 *   Chapter One — The Beginning
 *
 * Output files: `Chapter_01.md`, `Chapter_02.md`, etc.
 * Each file retains the chapter heading as its first line.
 */
export async function splitBookIntoChapters(
    bookUri: vscode.Uri,
): Promise<SplitResult> {
    const errors: string[] = [];

    // Read the full book
    const rawBytes = await vscode.workspace.fs.readFile(bookUri);
    const content = Buffer.from(rawBytes).toString('utf-8');
    const lines = content.split('\n');

    // Find chapter boundaries
    interface ChapterInfo {
        number: number;
        title: string;
        startLine: number;
    }

    const chapters: ChapterInfo[] = [];
    for (let i = 0; i < lines.length; i++) {
        const match = CHAPTER_HEADING.exec(lines[i]);
        if (match) {
            const chapNum = parseChapterNumber(match[1]);
            if (chapNum !== null) {
                chapters.push({
                    number: chapNum,
                    title: (match[2] ?? '').trim(),
                    startLine: i,
                });
            }
        }
    }

    if (chapters.length === 0) {
        throw new Error(
            'No chapters found.\n\n'
            + 'Expected headings like "Chapter 1: Title", "Chapter One", or "## Chapter 3".\n'
            + 'The word "Chapter" must be the first word on the line.'
        );
    }

    // Determine output folder (chapters/ next to the book file)
    const bookDir = path.dirname(bookUri.fsPath);
    const outputFolder = path.join(bookDir, 'chapters');

    // Create the folder if it doesn't exist
    if (!fs.existsSync(outputFolder)) {
        fs.mkdirSync(outputFolder, { recursive: true });
    }

    // Split and write each chapter
    let chaptersCreated = 0;

    for (let idx = 0; idx < chapters.length; idx++) {
        const chapter = chapters[idx];
        const startLine = chapter.startLine;
        const endLine = idx < chapters.length - 1
            ? chapters[idx + 1].startLine
            : lines.length;

        // Extract chapter content (includes the heading)
        const chapterLines = lines.slice(startLine, endLine);

        // Trim trailing blank lines
        while (chapterLines.length > 0 && chapterLines[chapterLines.length - 1].trim() === '') {
            chapterLines.pop();
        }

        const chapterContent = chapterLines.join('\n') + '\n';

        // Filename: Chapter_01.md, Chapter_02.md, etc.
        const paddedNum = String(chapter.number).padStart(2, '0');
        const fileName = `Chapter_${paddedNum}.md`;
        const filePath = path.join(outputFolder, fileName);

        // Don't overwrite existing files
        if (fs.existsSync(filePath)) {
            errors.push(`Skipped ${fileName} — already exists`);
            continue;
        }

        try {
            fs.writeFileSync(filePath, chapterContent, 'utf-8');
            chaptersCreated++;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`Failed to write ${fileName}: ${msg}`);
        }
    }

    return { chaptersCreated, outputFolder, errors };
}
