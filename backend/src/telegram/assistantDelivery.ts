import { config, SupportedLang } from '../config/env.js';
import { stockServiceRequest } from '../supabase/shopHistory.js';
import { sendTelegramMessage, verifyTelegramConnection } from './telegramBot.js';

export async function deliverAssistantReport(id: string, report: string, lang: SupportedLang): Promise<string> {
  const [sent, unavailable, unconfirmed] = {
    en: ['Telegram accepted the report for your private chat.', 'Telegram report delivery is unavailable.', 'Telegram has not confirmed this request. It will not be resent automatically.'],
    hi: ['Telegram ने निजी चैट के लिए रिपोर्ट स्वीकार की।', 'Telegram पर रिपोर्ट भेजना अभी उपलब्ध नहीं है।', 'Telegram ने इस अनुरोध की पुष्टि नहीं की। इसे अपने आप दोबारा नहीं भेजा जाएगा।'],
    mr: ['Telegram ने खाजगी चॅटसाठी अहवाल स्वीकारला.', 'Telegram वर अहवाल पाठवणे सध्या शक्य नाही.', 'Telegram ने या विनंतीची पुष्टी केलेली नाही. ती पुन्हा आपोआप पाठवली जाणार नाही.'],
    gu: ['Telegram એ ખાનગી ચેટ માટે રિપોર્ટ સ્વીકાર્યો.', 'Telegram પર રિપોર્ટ મોકલવાની સેવા હાલમાં ઉપલબ્ધ નથી.', 'Telegram એ આ વિનંતીની પુષ્ટિ કરી નથી. તે આપમેળે ફરી મોકલાશે નહીં.'],
  }[lang];
  if (!config.useSupabase || !/^[a-f0-9]{36}$/.test(id)) return unavailable;
  const query = new URLSearchParams({ request_id: 'eq.' + id });
  try {
    const stored = await stockServiceRequest('kirana_report_deliveries', new URLSearchParams({
      ...Object.fromEntries(query), select: 'status',
    }));
    const [previous] = await stored.json() as Array<{status: string}>;
    if (previous) return previous.status === 'sent' ? sent : unconfirmed;
    if (!(await verifyTelegramConnection()).chat_verified) return unavailable;
    const claim = await stockServiceRequest('kirana_report_deliveries', new URLSearchParams({ on_conflict: 'request_id' }), {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({ request_id: id }),
    });
    if (!(await claim.json() as unknown[]).length) return unconfirmed;
  } catch {
    return unavailable;
  }
  let messageId: string;
  try {
    if (report.length > 4096) throw new Error('Report exceeds Telegram limits.');
    messageId = await sendTelegramMessage(report);
  } catch {
    await stockServiceRequest('kirana_report_deliveries', query, {
      method: 'PATCH', body: JSON.stringify({ status: 'unconfirmed' }),
    }).catch(() => {});
    return unconfirmed;
  }
  await stockServiceRequest('kirana_report_deliveries', query, {
    method: 'PATCH', body: JSON.stringify({ status: 'sent', message_id: messageId }),
  }).catch(() => {});
  return sent;
}
