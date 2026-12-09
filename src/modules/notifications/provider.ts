export interface EmailMessage {
  key: string; from: string; to: string; subject: string; html: string; text: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<string>;
}

export class DeliveryError extends Error {
  retryable: boolean;
  retryAfterSeconds: number;
  constructor(message: string, retryable: boolean, retryAfterSeconds = 0) {
    super(message);
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const resend: EmailProvider = {
  async send(message) {
    const key = process.env.RESEND_API_KEY?.trim();
    if (!key || !message.from) throw new DeliveryError('Configure RESEND_API_KEY and RESEND_FROM_EMAIL.', false);
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': message.key },
      body: JSON.stringify({ from: message.from, to: [message.to], subject: message.subject,
        html: message.html, text: message.text })
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const name = typeof body?.name === 'string' && /^[a-z_]{1,80}$/.test(body.name) ? body.name : '';
      const retryable = response.status >= 500 || response.status === 429 || response.status === 408 ||
        (response.status === 409 && name === 'concurrent_idempotent_requests');
      const header = response.headers.get('retry-after');
      let wait = Number(header);
      if (header && !Number.isFinite(wait)) wait = (Date.parse(header) - Date.now()) / 1000;
      throw new DeliveryError('Resend HTTP ' + response.status + (name ? ' (' + name + ')' : ''), retryable,
        Number.isFinite(wait) ? Math.max(0, Math.ceil(wait)) : 0);
    }
    if (typeof body?.id !== 'string' || !body.id) throw new DeliveryError('Resend returned no message ID.', true);
    return body.id;
  }
};
