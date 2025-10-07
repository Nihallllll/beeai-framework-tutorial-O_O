// Load environment variables early (expects GROQ_API_KEY for Groq provider)
import 'dotenv/config';

import { GroqChatModel } from 'bee-agent-framework/adapters/groq/backend/chat';
import { Message, Role } from 'bee-agent-framework/backend/message';
import readline from 'readline/promises';
import { stdin as input, stdout as output } from 'node:process';


// Guard for API key
if (!process.env.GROQ_API_KEY) {
    console.error('Missing GROQ_API_KEY in .env. Please add GROQ_API_KEY=your_key');
    process.exit(1);
}

// Instantiate model (you can change to another supported Groq model)
const llm = new GroqChatModel('llama-3.1-8b-instant');

// Maintain conversation history so the model has context
const conversation = [];

async function chat(userText) {
    conversation.push(Message.of({ role: Role.USER, text: userText }));
    const response = await llm.create({ messages: conversation });
    const reply = response.getTextContent();
    conversation.push(Message.of({ role: Role.ASSISTANT, text: reply }));
    return reply;
}

async function main() {
    const rl = readline.createInterface({ input, output });
    console.log('Interactive Groq chat (type /exit or /quit to leave)');
    try {
        for (;;) {
            const user = (await rl.question('You: ')).trim();
            if (!user) continue;
            if (['/exit', '/quit', '/q'].includes(user.toLowerCase())) {
                console.log('Goodbye!');
                break;
            }
            try {
                const reply = await chat(user);
                console.log('Assistant:', reply || '[empty response]');
            } catch (e) {
                console.error('Error generating response:', e?.message || e);
            }
        }
    } finally {
        rl.close();
    }
}

main().catch(e => {
    console.error('Fatal error:', e);
    process.exit(1);
});