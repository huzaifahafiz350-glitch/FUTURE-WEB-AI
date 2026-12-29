# Google Gemini

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey). Check Google's current prices and limits, and set a budget alert.
2. Set `AI_PROVIDER=gemini` for the API **and** the worker, then restart both.
3. Put the key in `GEMINI_API_KEY`, or in **Super Admin → System settings**, where it is stored encrypted and never shown again.
4. Test it in **AI assistant → Test**.

`GEMINI_MODEL` sets the default model. A workspace can choose another one from the allowed list.

## How cost is limited

- Each plan has a monthly limit on AI requests and tokens, checked on the server before every call.
- Exact FAQ matches, automation answers and repeated questions do not call Gemini.
- Only the most relevant knowledge and the last messages are sent, and the length of an answer is limited.
- AI usage is recorded per workspace under **Super Admin → AI usage**.

## Correct answers

The assistant may only state prices, stock, delivery and policies that are in the knowledge base. When the information is missing or confidence is low, it says so and hands the chat to a person. No AI is right every time, so test with your own questions before you switch on automatic replies.
