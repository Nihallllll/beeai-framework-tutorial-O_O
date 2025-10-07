
import { Role } from "bee-agent-framework/backend/message";
import dotenv from "dotenv"
dotenv.config({quiet:true});
// Load environment variables (expects GROQ_API_KEY in .env)
import 'dotenv/config';

// Correct imports from Bee Agent Framework
import { GroqChatModel } from 'bee-agent-framework/adapters/groq/backend/chat';
import { Message } from 'bee-agent-framework/backend/message';

// Optional: basic runtime guard for required API key
if (!process.env.GROQ_API_KEY) {
    console.error('GROQ_API_KEY is not set in your .env file. Please add it before running this script.');
    process.exit(1);
}

// Instantiate the Groq chat model.
// You can omit the model id to use the framework default (gemma2-9b-it) or pick any supported Groq model.
const llm = new GroqChatModel('llama-3.1-8b-instant');

async function main() {
    // Build a list of messages. Use Message.of with a role and text.
    const messages = [
        Message.of({ role: Role.USER, text: 'Hello! How are you today?' })
    ];

    // Call the model. The API method is `create`, not `generate`.
    const response = await llm.create({ messages });

    // Retrieve plain text output
    console.log('Model response:', response.getTextContent());
}

main().catch(err => {
    console.error('Error running chapter1 example:', err);
    process.exit(1);
});



// The previous response generation code has been replaced with the new main function.