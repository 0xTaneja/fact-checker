import { enabled } from "./catalog.mjs";
import { request, runProvider, ProviderError } from "./http.mjs";
import { normalizeReview, matchReviews } from "./reviews.mjs";

export const COFACTS_QUERY = `query PublishedCommunityChecks($text: String!) {
  ListArticles(filter: {moreLikeThis: {like: $text, minimumShouldMatch: "50%"}, articleReply: {replyTypes: [RUMOR, NOT_RUMOR]}}, first: 10) {
    edges { node { id text createdAt articleReplies(status: NORMAL) {
      status positiveFeedbackCount negativeFeedbackCount
      reply { id text type createdAt reference }
    } } }
  }
}`;

export async function cofactsReviews(claim, env = {}, { fetchImpl, includeRaw = false } = {}) {
  if (!enabled("cofacts", env)) return { provider: "cofacts", status: "disabled", reviews: [] };
  // Its coverage is predominantly Chinese. Operators may explicitly request
  // other languages, but every English check need not make an empty call.
  if (!/[\p{Script=Han}]/u.test(claim.claim) && !/^zh/.test(claim.language ?? "") && env.COFACTS_ALL_LANGUAGES !== "true") {
    return { provider: "cofacts", status: "not_applicable", reviews: [] };
  }
  return runProvider("cofacts", async () => {
    const response = await request(env.COFACTS_API_URL || "https://api.cofacts.tw/graphql", {
      fetchImpl, timeoutMs: 15000, json: { query: COFACTS_QUERY, variables: { text: claim.claim } },
    });
    if (response.errors?.length || !Array.isArray(response.data?.ListArticles?.edges)) throw new ProviderError("error", "Cofacts GraphQL lookup failed");
    const reviews = response.data.ListArticles.edges.flatMap(({ node }) => (node.articleReplies ?? []).flatMap((r) => {
      if (r.status !== "NORMAL" || !r.reply?.text || !["RUMOR", "NOT_RUMOR"].includes(r.reply.type)) return [];
      const row = normalizeReview({ id: `${node.id}:${r.reply.id}`, claim: node.text, publisher: "Cofacts community", publisherSite: "https://cofacts.tw",
        url: `https://cofacts.tw/article/${encodeURIComponent(node.id)}#${encodeURIComponent(r.reply.id)}`, rating: r.reply.type,
        explanation: r.reply.text, reviewDate: r.reply.createdAt, claimDate: node.createdAt, reviewKind: "community" }, "cofacts");
      return row ? [{ ...row, communityFeedback: { positive: r.positiveFeedbackCount, negative: r.negativeFeedbackCount }, reference: r.reply.reference ?? null }] : [];
    }));
    return { articleCount: response.data.ListArticles.edges.length, replyCount: reviews.length,
      reviews: matchReviews(claim.claim, reviews, 20, { allowPassage: true }), ...(includeRaw ? { raw: response } : {}) };
  });
}
