export const calls = [];
globalThis.__pushCalls = calls;
const webPush = {
  setVapidDetails() {},
  async sendNotification(subscription, payload, options) { calls.push({ endpoint: subscription.endpoint, options }); },
};
export default webPush;
