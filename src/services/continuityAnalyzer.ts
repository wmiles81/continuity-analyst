import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { callAI } from './aiClient';

// ─── Types ────────────────────────────────────────────────────────

/** A single observation of a character attribute in a chapter. */
export interface AttributeObservation {
    chapter: number;
    value: string;
    quote: string;
}

/** A tracked attribute with history across chapters. */
export interface TrackedAttribute {
    value: string;
    firstSeen: number;
    history: AttributeObservation[];
}

/** A continuity flag where an attribute changed unexpectedly. */
export interface ContinuityFlag {
    attribute: string;
    chapter: number;
    previous: string;
    current: string;
    previousChapter: number;
    quote: string;
    severity: 'error' | 'warning';
}

/** A character with tracked attributes. */
export interface TrackedCharacter {
    id: string;
    name: string;
    aliases: string[];
    role: string;
    attributes: Record<string, TrackedAttribute>;
    flags: ContinuityFlag[];
}

/** Root structure for the enhanced characters.json. */
export interface ContinuityData {
    characters: TrackedCharacter[];
    analysisProgress: {
        lastChapter: number;
        totalChapters: number;
    };
}

/** What the AI returns for a single character observation. */
interface AIExtraction {
    character: string;
    attribute: string;
    value: string;
    quote: string;
}

// ─── Attribute categories that should flag on change ─────────────

/** 
 * Physical attributes that should NOT change — flags as error.
 * These are innate traits. 
 */
const IMMUTABLE_ATTRIBUTES = new Set([
    'eye_color', 'hair_color', 'skin_tone', 'height', 'build',
    'scars', 'tattoos', 'birthmarks', 'accent', 'age',
]);

/**
 * Mutable attributes that can change but should be tracked — flags as warning.
 * These are situational.
 */
const MUTABLE_ATTRIBUTES = new Set([
    'clothing', 'hairstyle', 'weapon', 'jewelry', 'location',
    'vehicle', 'companion', 'mood', 'injury',
]);

// ─── AI Prompt ───────────────────────────────────────────────────

const EXTRACTION_PROMPT = `You are a continuity analyst for fiction. Read the chapter below and extract EVERY observable character attribute.

RULES:
1. Only extract attributes that are EXPLICITLY stated or directly described in the text.
2. Use CONCRETE, SPECIFIC values — not vague meta-descriptions.
   - GOOD: "brown" for eye_color, "blond" for hair_color, "6'4\\"" for height
   - BAD: "dark" for eye_color (dark is a quality of pupils, not a color), "light" for hair_color
   - If the text says "dark eyes" without specifying a color, use the exact text: "dark eyes (unspecified color)"
   - If the text says "dark hair", extract the specific color if given, or "dark (unspecified)" if not
3. For clothing, describe the specific item: "red silk dress", not just "dress"
4. Include a BRIEF exact quote from the text that supports each observation (max 15 words).
5. Use the character's proper name. If only a descriptor is given (e.g., "the man"), use that descriptor.

ATTRIBUTE CATEGORIES (use these exact keys):
- eye_color, hair_color, skin_tone, height, build
- scars, tattoos, birthmarks, accent, age
- clothing, hairstyle, weapon, jewelry, location
- vehicle, companion, mood, injury

Return a JSON array of observations. ONLY output valid JSON, no commentary.

Example output:
[
  {"character": "Elena", "attribute": "clothing", "value": "red silk dress", "quote": "A beautiful ornament in a red silk dress"},
  {"character": "Elena", "attribute": "weapon", "value": "ceramic knife strapped to inner thigh", "quote": "the ceramic knife strapped to my inner thigh"},
  {"character": "Ares", "attribute": "height", "value": "6'4\\"", "quote": "Six-four at least"},
  {"character": "Ares", "attribute": "hair_color", "value": "dark", "quote": "Dark hair, darker eyes"}
]

CHAPTER TEXT:
`;

// ─── Core Functions ──────────────────────────────────────────────

/**
 * Sends a chapter to the AI and extracts character attribute observations.
 */
export async function extractAttributesFromChapter(
    chapterNum: number,
    chapterText: string,
): Promise<AIExtraction[]> {
    const prompt = EXTRACTION_PROMPT + chapterText;

    const response = await callAI(prompt);

    // Parse the JSON response — handle markdown code fences
    let cleaned = response.trim();
    if (cleaned.startsWith('```')) {
        cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
    }

    let extractions: AIExtraction[];
    try {
        extractions = JSON.parse(cleaned) as AIExtraction[];
    } catch {
        throw new Error(
            `AI returned invalid JSON for chapter ${chapterNum}. ` +
            `Response started with: "${response.slice(0, 100)}…"`
        );
    }

    if (!Array.isArray(extractions)) {
        throw new Error(`AI response for chapter ${chapterNum} was not a JSON array.`);
    }

    // Validate and normalize
    return extractions
        .filter(e => e.character && e.attribute && e.value)
        .map(e => ({
            character: e.character.trim(),
            attribute: e.attribute.trim().toLowerCase().replace(/\s+/g, '_'),
            value: e.value.trim(),
            quote: (e.quote ?? '').trim(),
        }));
}

/**
 * Merges extracted attributes into existing character data.
 * Returns newly generated flags for inconsistencies.
 */
export function mergeAttributes(
    data: ContinuityData,
    chapterNum: number,
    extractions: AIExtraction[],
): ContinuityFlag[] {
    const newFlags: ContinuityFlag[] = [];

    for (const ext of extractions) {
        // Find or create character
        let char = data.characters.find(
            c => c.name.toLowerCase() === ext.character.toLowerCase()
                || c.aliases.some(a => a.toLowerCase() === ext.character.toLowerCase())
        );

        if (!char) {
            const id = ext.character.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            char = {
                id,
                name: ext.character,
                aliases: [],
                role: 'Unknown',
                attributes: {},
                flags: [],
            };
            data.characters.push(char);
        }

        // Get or create attribute tracker
        const attrKey = ext.attribute;
        const existing = char.attributes[attrKey];

        if (!existing) {
            // First observation — create tracker
            char.attributes[attrKey] = {
                value: ext.value,
                firstSeen: chapterNum,
                history: [{ chapter: chapterNum, value: ext.value, quote: ext.quote }],
            };
        } else {
            // Add observation to history
            existing.history.push({ chapter: chapterNum, value: ext.value, quote: ext.quote });

            // Check for inconsistency
            const prevValue = existing.value.toLowerCase();
            const newValue = ext.value.toLowerCase();

            if (prevValue !== newValue) {
                // Determine severity based on attribute type
                let severity: 'error' | 'warning' = 'warning';
                if (IMMUTABLE_ATTRIBUTES.has(attrKey)) {
                    severity = 'error';
                }

                const flag: ContinuityFlag = {
                    attribute: attrKey,
                    chapter: chapterNum,
                    previous: existing.value,
                    current: ext.value,
                    previousChapter: existing.history[existing.history.length - 2]?.chapter ?? existing.firstSeen,
                    quote: ext.quote,
                    severity,
                };

                char.flags.push(flag);
                newFlags.push(flag);

                // Update current value to latest observation
                existing.value = ext.value;
            }
        }
    }

    return newFlags;
}

/**
 * Loads the continuity data from .continuity/characters.json.
 * If the file has the old format (no analysisProgress), migrates it.
 */
export function loadContinuityData(wsPath: string): ContinuityData {
    const jsonPath = path.join(wsPath, '.continuity', 'characters.json');

    if (!fs.existsSync(jsonPath)) {
        return {
            characters: [],
            analysisProgress: { lastChapter: 0, totalChapters: 0 },
        };
    }

    const raw = fs.readFileSync(jsonPath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    // Migrate from old format if needed
    if (!parsed.analysisProgress) {
        const oldChars = (parsed.characters ?? []) as Record<string, unknown>[];
        const migrated: TrackedCharacter[] = oldChars.map(c => ({
            id: String(c.id ?? ''),
            name: String(c.name ?? ''),
            aliases: [],
            role: String(c.role ?? 'Unknown'),
            attributes: {},
            flags: [],
        }));

        return {
            characters: migrated,
            analysisProgress: { lastChapter: 0, totalChapters: 0 },
        };
    }

    return parsed as unknown as ContinuityData;
}

/**
 * Saves continuity data back to .continuity/characters.json.
 */
export function saveContinuityData(wsPath: string, data: ContinuityData): void {
    const dirPath = path.join(wsPath, '.continuity');
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
    const jsonPath = path.join(dirPath, 'characters.json');
    fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf-8');
}

/**
 * Gets sorted chapter files from the chapters/ directory.
 */
function getChapterFiles(wsPath: string): { num: number; path: string }[] {
    const chapDir = path.join(wsPath, 'chapters');
    if (!fs.existsSync(chapDir)) { return []; }

    return fs.readdirSync(chapDir)
        .filter(f => /^Chapter_\d+\.md$/i.test(f))
        .map(f => ({
            num: parseInt(f.match(/(\d+)/)?.[1] ?? '0', 10),
            path: path.join(chapDir, f),
        }))
        .sort((a, b) => a.num - b.num);
}

/**
 * Runs the full continuity analysis with parallel batch extraction.
 * Chapters are extracted in batches of BATCH_SIZE concurrently,
 * then merged sequentially to preserve proper flag detection.
 */
export async function analyzeAllChapters(
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    token: vscode.CancellationToken,
): Promise<{ chaptersAnalyzed: number; totalFlags: number }> {
    const BATCH_SIZE = 4;

    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) {
        throw new Error('No workspace folder open.');
    }

    const wsPath = wsFolder.uri.fsPath;
    const chapters = getChapterFiles(wsPath);

    if (chapters.length === 0) {
        throw new Error(
            'No chapter files found in chapters/.\n'
            + 'Run "Split Book into Chapters" first.'
        );
    }

    const data = loadContinuityData(wsPath);
    data.analysisProgress.totalChapters = chapters.length;

    const startFrom = data.analysisProgress.lastChapter + 1;
    const remaining = chapters.filter(c => c.num >= startFrom);

    if (remaining.length === 0) {
        return { chaptersAnalyzed: 0, totalFlags: 0 };
    }

    let chaptersAnalyzed = 0;
    let totalFlags = 0;
    const increment = 100 / remaining.length;

    // Process in batches of BATCH_SIZE
    for (let batchStart = 0; batchStart < remaining.length; batchStart += BATCH_SIZE) {
        if (token.isCancellationRequested) { break; }

        const batch = remaining.slice(batchStart, batchStart + BATCH_SIZE);
        const batchNums = batch.map(c => c.num).join(', ');

        progress.report({
            message: `Extracting chapters ${batchNums} (${batchStart + batch.length}/${remaining.length})…`,
        });

        // Fire all extractions in parallel
        const extractionResults = await Promise.allSettled(
            batch.map(async chapter => {
                const text = fs.readFileSync(chapter.path, 'utf-8');
                const extractions = await extractAttributesFromChapter(chapter.num, text);
                return { chapter, extractions };
            }),
        );

        // Merge results SEQUENTIALLY (in chapter order) for correct flag detection
        for (const result of extractionResults) {
            if (token.isCancellationRequested) { break; }

            if (result.status === 'fulfilled') {
                const { chapter, extractions } = result.value;
                const flags = mergeAttributes(data, chapter.num, extractions);

                data.analysisProgress.lastChapter = chapter.num;
                totalFlags += flags.length;
                chaptersAnalyzed++;
            } else {
                // Extraction failed — log and skip
                console.error(`Extraction failed: ${result.reason}`);
            }

            progress.report({ increment });
        }

        // Save after each batch so progress isn't lost
        saveContinuityData(wsPath, data);
    }

    return { chaptersAnalyzed, totalFlags };
}
