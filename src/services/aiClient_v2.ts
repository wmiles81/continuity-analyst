import * as vscode from 'vscode';

/**
 * Configuration for the AI API connection.
 */
interface AIClientConfig {
    apiEndpoint: string;
    apiKey: string;
    model: string;
}

/**
 * Retrieves AI client configuration.
 * Priority: environment variable for API key, VS Code settings for overrides.
 */
function getConfig(): AIClientConfig {
    const config = vscode.workspace.getConfiguration('continuityEngine');

    // API key: environment variable takes priority, then VS Code setting
    const apiKey = process.env.OPENROUTER_API_KEY
        || config.get<string>('aiApiKey', '');

    return {
        apiEndpoint: config.get<string>(
            'aiEndpoint',
            'https://openrouter.ai/api/v1/chat/completions'
        ),
        apiKey,
        model: config.get<string>('aiModel', 'gpt-4o-mini'),
    };
}

/**
 * Sends a prompt to an external AI API and returns the response text.
 *
 * @param prompt - The text prompt to send to the AI model.
 * @returns The AI-generated response string.
 * @throws Error if the API key is not configured, or the request fails.
 *
 * @example
 * ```ts
 * const analysis = await callAI("Summarize the following scene...");
 * ```
 */
export async function callAI(prompt: string): Promise<string> {
    const { apiEndpoint, apiKey, model } = getConfig();

    if (!apiKey) {
        throw new Error(
            'OPENROUTER_API_KEY not configured in .env'
        );
    }

    const body = JSON.stringify({
        model,
        messages: [
            {
                role: 'system',
                content: 'You are a fiction continuity analyst. Respond concisely and precisely.',
            },
            {
                role: 'user',
                content: prompt,
            },
        ],
        temperature: 0.3,
    });

    const response = await fetch(apiEndpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body,
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`AI API request failed (${response.status}): ${errorText}`);
    }

    const data = await response.json() as {
        choices?: { message?: { content?: string } }[];
    };

    const content = data.choices?.[0]?.message?.content;
    if (!content) {
        throw new Error('AI API returned an empty response.');
    }

    return content.trim();
}

