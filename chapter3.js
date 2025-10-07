// Load environment variables early (expects GROQ_API_KEY for Groq provider)
import 'dotenv/config';

import { GroqChatModel } from 'bee-agent-framework/adapters/groq/backend/chat';
import { Message, Role } from 'bee-agent-framework/backend/message';
import readline from 'readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { BeeAgent } from 'bee-agent-framework/agents/bee/agent';
import { TokenMemory } from 'bee-agent-framework/memory/tokenMemory';
import { DuckDuckGoSearchTool } from 'bee-agent-framework/tools/search/duckDuckGoSearch';
import { OpenMeteoTool } from 'bee-agent-framework/tools/weather/openMeteo';
import { sqlSmartQuery } from './custom-tool.js';


// Guard for API key
if (!process.env.GROQ_API_KEY) {
    console.error('Missing GROQ_API_KEY in .env. Please add GROQ_API_KEY=your_key');
    process.exit(1);
}
// Instantiate model (you can change to another supported Groq model)
const llm = new GroqChatModel('llama-3.3-70b-versatile');
const memory = new TokenMemory({llm})
const tools = [
    new DuckDuckGoSearchTool(),
    new OpenMeteoTool(),
     sqlSmartQuery
];
const agent = new BeeAgent({
    llm,
    memory,
    tools
})
// Maintain conversation history so the model has context
const conversation = [];

async function chat(userText) {
    const res = await agent.run({
        prompt : userText
    }).observe((emitter)=>{
        emitter.on("update" , ({data, update ,  meta})=>{
            console.log(`Agent ${update.key} : ${update.value}`);
        })
    });

    return res.result.text;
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