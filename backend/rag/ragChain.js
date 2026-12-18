import { GoogleGenerativeAI } from '@google/generative-ai';
import { generateEmbedding } from './embeddings.js';
import { querySimilar, indexSize } from './vectorStore.js';
import { Job, User } from '../models/index.js';

const getGenAI = () =>
  process.env.GEMINI_API_KEY ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY) : null;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'in', 'on', 'at', 'for', 'to', 'of', 'and', 'or', 'is', 'are',
  'find', 'search', 'show', 'me', 'my', 'near', 'nearby', 'this', 'week', 'today',
  'now', 'needed', 'need', 'looking', 'want', 'available', 'skilled', 'urgent', 'with',
  'jobs', 'job', 'work', 'workers', 'worker', 'people', 'local', 'please', 'help'
]);

const extractKeywords = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

const formatMatchesAnswer = (userQuery, jobs, users, note = '') => {
  if (jobs.length === 0 && users.length === 0) {
    return `🤖 **NOVARA AI**\n\nI searched the database for **"${userQuery}"** but didn't find matching open jobs or workers yet.\n\nTry posting a job or searching categories like **Delivery**, **Tutoring**, **Cleaning**, or **Poster Design**.${note}`;
  }

  let out = `🔍 **NOVARA AI Results for: "${userQuery}"**\n\n`;

  if (jobs.length > 0) {
    out += `**📋 Matching Jobs (${jobs.length} found):**\n\n`;
    jobs.slice(0, 5).forEach((j, i) => {
      out += `**${i + 1}. ${j.title}**\n`;
      out += `📍 ${j.address}\n`;
      out += `💰 ₹${j.paymentAmount} (${j.paymentMode}) · ⚡ ${j.urgency} urgency\n`;
      out += `🏷️ ${j.category} · Posted by ${j.postedBy || 'Employer'}\n`;
      if (j.description) out += `📝 ${j.description}\n`;
      out += `\n`;
    });
  }

  if (users.length > 0) {
    out += `**👥 Matching Workers (${users.length} found):**\n\n`;
    users.slice(0, 3).forEach((u, i) => {
      out += `**${i + 1}. ${u.name}** (${u.role})\n`;
      out += `⭐ ${u.rating || 0} rating · ${u.availability !== false ? '✅ Available' : '❌ Busy'}\n`;
      if (u.skills && (!Array.isArray(u.skills) || u.skills.length > 0)) {
        out += `🛠️ Skills: ${Array.isArray(u.skills) ? u.skills.join(', ') : u.skills}\n`;
      }
      out += `\n`;
    });
  }

  out += `👉 Go to the **Jobs page** to apply or post a job!${note}`;
  return out;
};

const keywordDatabaseFallback = async (userQuery, totalIndexed) => {
  const keywords = extractKeywords(userQuery);
  const wantsWorkers = /\b(worker|workers|tutor|tutors|plumber|electrician|helper|hire|candidate)\b/i.test(userQuery);
  const wantsJobs = /\b(job|jobs|work|delivery|cleaning|design|photography|tutoring)\b/i.test(userQuery) || !wantsWorkers;

  let matchedJobs = [];
  let matchedUsers = [];

  try {
    const [dbJobs, dbUsers] = await Promise.all([
      Job.findAll({
        where: { status: 'Open' },
        include: [{ model: User, as: 'postedBy', attributes: ['name', 'rating'] }],
        order: [['createdAt', 'DESC']],
        limit: 100
      }),
      User.findAll({
        attributes: ['id', 'name', 'role', 'skills', 'rating', 'reviewsCount', 'address', 'availability', 'bio'],
        limit: 100
      })
    ]);

    const scoreMatch = (haystack) => {
      if (keywords.length === 0) return 1;
      const lower = haystack.toLowerCase();
      return keywords.reduce((acc, kw) => (lower.includes(kw) ? acc + 1 : acc), 0);
    };

    if (wantsJobs) {
      matchedJobs = dbJobs
        .map((j) => {
          const obj = j.toJSON();
          const text = `${obj.title} ${obj.category} ${obj.description} ${obj.address} ${obj.urgency}`;
          return {
            score: scoreMatch(text),
            meta: {
              id: obj.id,
              type: 'job',
              title: obj.title,
              category: obj.category,
              address: obj.address,
              paymentAmount: obj.paymentAmount,
              paymentMode: obj.paymentMode,
              urgency: obj.urgency,
              status: obj.status,
              postedBy: obj.postedBy?.name || 'Employer',
              description: obj.description?.slice(0, 200)
            }
          };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map((item) => item.meta);
    }

    if (wantsWorkers || matchedJobs.length === 0) {
      matchedUsers = dbUsers
        .map((u) => {
          const obj = u.toJSON();
          const skillsText = Array.isArray(obj.skills) ? obj.skills.join(' ') : obj.skills || '';
          const text = `${obj.name} ${obj.role} ${skillsText} ${obj.address || ''} ${obj.bio || ''}`;
          return {
            score: scoreMatch(text),
            meta: {
              id: obj.id,
              type: 'user',
              name: obj.name,
              role: obj.role,
              skills: obj.skills,
              rating: obj.rating,
              reviewsCount: obj.reviewsCount,
              address: obj.address,
              availability: obj.availability
            }
          };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((item) => item.meta);
    }
  } catch (dbErr) {
    console.error('[NOVARA AI] DB keyword fallback failed:', dbErr.message);
  }

  const sources = [...matchedJobs, ...matchedUsers];
  const note = process.env.GEMINI_API_KEY
    ? ''
    : '\n\n💡 *Running in instant database search mode — add `GEMINI_API_KEY` in Vercel Environment Variables for full Gemini conversational AI.*';

  return {
    answer: formatMatchesAnswer(userQuery, matchedJobs, matchedUsers, note),
    sources,
    totalIndexed,
    queryProcessed: userQuery
  };
};

const SYSTEM_PROMPT = `You are NOVARA AI, a smart hyperlocal job assistant for HyperLocal Connect — a platform that connects local workers with job opportunities and helps find skilled people.

Your instructions are:
1. Prioritize answering the user's query directly and accurately.
2. If the user query is about finding jobs, workers, or service categories, search through the provided database context below and present the best matches clearly.
3. If the user asks a general question, platform support question (e.g. how to apply, how payments work, how to post a job, how to verify Aadhar), or general knowledge question, answer it directly and correctly using your general knowledge. Do not say "insufficient context" for general questions; answer them naturally and align your response with the platform's features (e.g. mentioning the Jobs page, Payments tab, Profile verification page, or Emergency Hub).

When listing jobs/users:
- Be conversational and helpful
- Highlight key details like pay, location, urgency
- Format responses clearly with bolding
- Always end with an encouraging call-to-action`;

/**
 * Main RAG query function
 * 1. Embed user query
 * 2. Find similar jobs via vector search
 * 3. Build context from retrieved jobs
 * 4. Send to Gemini LLM with structured prompt
 * 5. Return AI response + raw matches
 */
export const queryRAG = async (userQuery) => {
  const queryClean = userQuery.trim().toLowerCase();
  
  // List of patterns that indicate conversational, greeting, gratitude, or identity queries
  const conversationalPatterns = [
    /\b(hi|hello|hey|yo|greetings|good\s*morning|good\s*afternoon|good\s*evening)\b/i,
    /\b(thanks|thank\s*you|thankyou)\b/i,
    /\b(bye|goodbye|see\s*you)\b/i,
    /\b(who\s*are\s*you|what\s*is\s*your\s*name|your\s*name|about\s*yourself|about\s*you|tell\s*me\s*about\s*you|tell\s*about\s*yourself|who\s*are\s*u|who\s*r\s*u)\b/i,
    /\b(how\s*are\s*you|how\s*is\s*it\s*going|how's\s*it\s*going|whats\s*up|what's\s*up|how\s*do\s*you\s*do|how\s*are\s*you\s*doing)\b/i,
    /\b(ok|okay|cool|fine|nice|great|awesome|sure|good|perfect|yes|no|yeah|yep|nope)\b/i,
    /\b(yourself|you)\b/i
  ];

  // Strong keywords that indicate a job/worker search query
  const searchKeywords = ['job', 'work', 'hire', 'post', 'find', 'search', 'apply', 'delivery', 'tutor', 'clean', 'plumb', 'electric', 'driver', 'cook', 'maid', 'helper', 'ngo', 'opportunity', 'skills', 'coordinates', 'address', 'payment', 'money', 'rupees'];

  const matchesConversational = conversationalPatterns.some(pattern => pattern.test(queryClean));
  const hasSearchKeyword = searchKeywords.some(keyword => queryClean.includes(keyword));

  // It is conversational if it matches a conversational pattern and does not contain job search terms
  const isConversational = matchesConversational && !hasSearchKeyword;
  
  if (isConversational) {
    const prompt = `You are NOVARA AI, a friendly hyperlocal job assistant for HyperLocal Connect.
The user said: "${userQuery}"
Provide a warm, polite, and brief response (e.g., greeting them back, saying "my pleasure!" / "you're welcome!", explaining how you can help them find local jobs or hire workers). Do not list or reference any jobs or database results.`;

    const MODELS_TO_TRY = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-pro'];
    let answer = '';
    const genAI = getGenAI();

    if (genAI) {
      for (const modelName of MODELS_TO_TRY) {
        try {
          const model = genAI.getGenerativeModel({ model: modelName });
          const result = await model.generateContent(prompt);
          answer = result.response.text();
          break;
        } catch (llmErr) {
          console.error(`[RAG] Conversational Model ${modelName} failed:`, llmErr.message);
        }
      }
    }

    if (!answer) {
      if (/thank/i.test(queryClean)) {
        answer = "My pleasure! Let me know if you need help finding jobs or posting a new opportunity. 😊";
      } else if (/bye/i.test(queryClean)) {
        answer = "Goodbye! Have a great day ahead. Feel free to return whenever you need to find local help or work. 👋";
      } else if (/who/i.test(queryClean) || /name/i.test(queryClean) || /yourself/i.test(queryClean) || /about\s*you/i.test(queryClean)) {
        answer = "I am NOVARA AI, the HyperLocal Connect assistant. I'm here to help you search for jobs and find skilled workers in your local community! 🤖";
      } else if (/how\s*are\s*you/i.test(queryClean) || /how\s*is\s*it/i.test(queryClean) || /how's\s*it/i.test(queryClean) || /what\s*'s\s*up/i.test(queryClean) || /whats\s*up/i.test(queryClean) || /how\s*do\s*you\s*do/i.test(queryClean)) {
        answer = "I'm doing great, thank you for asking! 😊 I'm ready to help you find jobs or local professionals. What can I do for you today?";
      } else if (/\b(ok|okay|cool|fine|nice|great|awesome|sure|good|perfect|yes|no|yeah|yep|nope)\b/i.test(queryClean)) {
        answer = "Awesome! Let me know if you want to search for a specific job (like 'delivery' or 'tutor') or find local professionals. 👍";
      } else {
        answer = "Hello! 👋 How can I help you today? You can ask me to find specific jobs (like 'Tutoring' or 'Delivery'), or find workers with specific skills near you.";
      }
    }

    return {
      answer,
      sources: [],
      totalIndexed: indexSize(),
      queryProcessed: userQuery
    };
  }

  const totalIndexed = indexSize();

  if (!process.env.GEMINI_API_KEY || totalIndexed === 0) {
    return await keywordDatabaseFallback(userQuery, totalIndexed);
  }

  // Step 1: Embed the user's query
  let queryEmbedding;
  try {
    queryEmbedding = await generateEmbedding(userQuery);
  } catch (err) {
    console.error('[RAG] Embedding failed, falling back to DB keyword search:', err.message);
    return await keywordDatabaseFallback(userQuery, totalIndexed);
  }

  // Step 2: Vector search — find top-K similar jobs
  const topMatches = querySimilar(queryEmbedding, 8);

  if (topMatches.length === 0) {
    return {
      answer: `I searched through ${totalIndexed} jobs but couldn't find anything matching "${userQuery}". Try searching with different keywords like the category (Tutoring, Delivery, Cleaning), location, or pay range.`,
      sources: [],
      totalIndexed
    };
  }

  // Step 3: Build structured context from retrieved jobs and users
  const jobMatches = topMatches.filter(m => m.metadata.type === 'job');
  const userMatches = topMatches.filter(m => m.metadata.type === 'user');

  let contextBlock = '';

  if (jobMatches.length > 0) {
    contextBlock += 'JOBS:\n' + jobMatches.map((match, idx) => {
      const m = match.metadata;
      return `[Job ${idx + 1}]
Title: ${m.title}
Category: ${m.category}
Location: ${m.address}
Pay: ₹${m.paymentAmount} via ${m.paymentMode}
Urgency: ${m.urgency}
Status: ${m.status}
Posted by: ${m.postedBy} (Rating: ${m.rating > 0 ? m.rating.toFixed(1) + '★' : 'New'})
Description: ${m.description || 'No description'}
Relevance Score: ${(match.score * 100).toFixed(0)}%`;
    }).join('\n\n---\n\n') + '\n\n';
  }

  if (userMatches.length > 0) {
    contextBlock += 'USERS:\n' + userMatches.map((match, idx) => {
      const m = match.metadata;
      return `[User ${idx + 1}]
Name: ${m.name}
Role: ${m.role}
Skills: ${Array.isArray(m.skills) ? m.skills.join(', ') : m.skills}
Rating: ${m.rating} stars (${m.reviewsCount} reviews)
Location: ${m.address || 'Not specified'}
Available: ${m.availability ? 'Yes' : 'No'}
Bio: ${m.bio || 'No bio'}
Relevance Score: ${(match.score * 100).toFixed(0)}%`;
    }).join('\n\n---\n\n');
  }

  // Step 4: Build prompt and call Gemini
  const prompt = `${SYSTEM_PROMPT}

USER QUERY: "${userQuery}"

RETRIEVED CONTEXT (from database, sorted by relevance):
${contextBlock}

Please provide:
1. A direct answer to the user's query
2. The top 3 best matching jobs (if relevant)
3. The top 3 best matching users (if relevant)
4. Brief explanation of why each matches
5. Any alternatives if available
6. A helpful next step (like "Click Apply Now on the Jobs page" or "Contact this user")`;

  const MODELS_TO_TRY = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-pro'];
  let answer = '';
  let lastError = null;
  const genAI = getGenAI();

  if (genAI) {
    for (const modelName of MODELS_TO_TRY) {
      try {
        console.log(`[RAG] Trying model: ${modelName}`);
        const model = genAI.getGenerativeModel({ model: modelName });
        const result = await model.generateContent(prompt);
        answer = result.response.text();
        console.log(`[RAG] Success with model: ${modelName}`);
        break;
      } catch (llmErr) {
        console.error(`[RAG] Model ${modelName} failed:`, llmErr.message);
        lastError = llmErr;
      }
    }
  }

  if (!answer) {
    // Fallback: Format results directly without LLM
    console.log('[RAG] Using fallback formatter (no LLM)');
    const bestScore = topMatches[0]?.score || 0;

    if (bestScore < 0.35) {
      answer = formatMatchesAnswer(userQuery, [], []);
    } else {
      answer = formatMatchesAnswer(
        userQuery,
        jobMatches.map((m) => m.metadata),
        userMatches.map((m) => m.metadata)
      );
    }
  }

  return {
    answer,
    sources: topMatches.map(m => m.metadata),
    totalIndexed,
    queryProcessed: userQuery
  };
};
