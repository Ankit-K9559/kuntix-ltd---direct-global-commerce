import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  findProductsByIds,
  initMongo,
  insertMessage,
  insertOrderWithShipment,
  insertProduct,
  insertRfq,
  insertShipment,
  isMongoReady,
  listCommerceSnapshot,
  listPortalMessages,
} from './server/mongoStore.ts';
import type {
  CartItem,
  PortalMessage,
  PortalRole,
  Product,
  RfqRecord,
  ShipmentRecord,
  TradeOrder,
} from './src/types/commerce.ts';
import {
  clampInteger,
  isValidCorporateEmail,
  sanitizeMultiline,
  sanitizeSingleLine,
} from './src/utils/validation.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24;

const ALLOWED_ROLES = new Set<PortalRole>(['customer', 'wholesaler', 'supplier']);
const ALLOWED_CATEGORIES = new Set<Product['category']>([
  'Industrial',
  'Energy',
  'Electronics',
  'Logistics',
]);
const ALLOWED_MODES = new Set<ShipmentRecord['mode']>([
  'Ocean',
  'Air',
  'Land',
  'Port',
]);
const ALLOWED_CHECKOUT_INCOTERMS = new Set(['FOB', 'CIF', 'DDP']);
const ALLOWED_PAYMENT_METHODS = new Set([
  'Escrow Wire',
  'Letter of Credit',
  'Trade Card',
]);

interface PortalSession {
  role: PortalRole;
  email: string;
  exp: number;
}

interface AuthenticatedRequest extends Request {
  portalSession?: PortalSession;
}

const ROLE_LABELS: Record<PortalRole, string> = {
  customer: 'Enterprise Buyer',
  wholesaler: 'Regional Wholesaler',
  supplier: 'Verified Manufacturer',
};

function signPortalToken(session: PortalSession): string {
  const payloadB64 = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyPortalToken(token: string): PortalSession | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= token.length - 1) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.role !== 'string' ||
      !ALLOWED_ROLES.has(obj.role as PortalRole) ||
      typeof obj.email !== 'string' ||
      typeof obj.exp !== 'number' ||
      Date.now() > obj.exp
    ) {
      return null;
    }
    return {
      role: obj.role as PortalRole,
      email: obj.email,
      exp: obj.exp,
    };
  } catch {
    return null;
  }
}

function requirePortalAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required for portal action.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const session = verifyPortalToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.portalSession = session;
  next();
}

function readString(body: Record<string, unknown>, key: string, maxLen: number): string {
  const val = body[key];
  if (typeof val !== 'string') return '';
  return sanitizeSingleLine(val, maxLen);
}

function readMultiline(body: Record<string, unknown>, key: string, maxLen: number): string {
  const val = body[key];
  if (typeof val !== 'string') return '';
  return sanitizeMultiline(val, maxLen);
}

async function startServer(): Promise<void> {
  void initMongo();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    next(err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      database: isMongoReady() ? 'mongodb' : 'fallback',
    });
  });

  app.post('/api/auth/session', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid session payload.' });
      return;
    }

    const rawRole = body.role;
    if (typeof rawRole !== 'string' || !ALLOWED_ROLES.has(rawRole as PortalRole)) {
      res.status(400).json({ error: 'Select a valid trade workspace role.' });
      return;
    }

    const email = readString(body, 'email', 254);
    if (email && !isValidCorporateEmail(email)) {
      res.status(400).json({ error: 'Enter a valid corporate email address.' });
      return;
    }

    const session: PortalSession = {
      role: rawRole as PortalRole,
      email,
      exp: Date.now() + SESSION_TTL_MS,
    };

    const token = signPortalToken(session);
    res.json({
      token,
      role: session.role,
      email: session.email,
    });
  });

  app.get('/api/commerce', async (_req, res) => {
    try {
      const snapshot = await listCommerceSnapshot();
      res.json(snapshot);
    } catch {
      res.status(500).json({ error: 'Failed to load commerce catalog and ledger.' });
    }
  });

  app.get('/api/portal/data', requirePortalAuth, async (_req, res) => {
    try {
      const [snapshot, messages] = await Promise.all([
        listCommerceSnapshot(),
        listPortalMessages(),
      ]);
      res.json({
        ...snapshot,
        messages,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load portal workspace data.' });
    }
  });

  app.post('/api/products', requirePortalAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid SKU payload.' });
      return;
    }

    const name = readString(body, 'name', 120);
    const origin = readString(body, 'origin', 80);
    const rawCat = body.category;
    const category: Product['category'] =
      typeof rawCat === 'string' && ALLOWED_CATEGORIES.has(rawCat as Product['category'])
        ? (rawCat as Product['category'])
        : 'Industrial';

    if (!name || !origin) {
      res.status(400).json({ error: 'SKU name and origin port are required.' });
      return;
    }

    const rawPrice = Number(body.unitPrice);
    const rawMoq = Number(body.moq);
    if (!Number.isFinite(rawPrice) || !Number.isFinite(rawMoq) || rawPrice < 1 || rawMoq < 1) {
      res.status(400).json({ error: 'Unit price and MOQ must be positive numbers.' });
      return;
    }

    const role = req.portalSession?.role || 'supplier';
    const skuCode = `KX-NEW-${crypto.randomInt(100, 999)}`;
    const product: Product = {
      id: `kx-${Date.now()}-${crypto.randomInt(10, 99)}`,
      sku: skuCode,
      name,
      category,
      supplier: ROLE_LABELS[role],
      origin,
      unitPrice: clampInteger(rawPrice, 1, 10000000, 1),
      moq: clampInteger(rawMoq, 1, 1000000, 1),
      unit: 'unit',
      leadTimeDays: 14,
      stockUnits: 1200,
      incoterm: 'FOB',
      visualCode: `${category.slice(0, 3).toUpperCase()}-01`,
    };

    try {
      const created = await insertProduct(product);
      res.status(201).json({ product: created });
    } catch {
      res.status(500).json({ error: 'Unable to save product SKU.' });
    }
  });

  app.post('/api/rfqs', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid RFQ payload.' });
      return;
    }

    const title = readString(body, 'title', 140);
    const buyer = readString(body, 'buyer', 140);
    const quantity = readString(body, 'quantity', 60) || 'Per Specification';
    const destination = readString(body, 'destination', 140);
    const category = readString(body, 'category', 40) || 'Industrial';

    if (!title || !buyer || !destination) {
      res.status(400).json({ error: 'Title, buyer, and destination are required.' });
      return;
    }

    const rawTarget = Number(body.targetPriceUsd ?? 0);
    const targetPriceUsd = Number.isFinite(rawTarget)
      ? clampInteger(rawTarget, 0, 100000000, 0)
      : 0;

    const rfq: RfqRecord = {
      id: `RFQ-${crypto.randomInt(4100, 9899)}`,
      title,
      buyer,
      category,
      quantity,
      targetPriceUsd,
      destination,
      status: 'Open',
      createdAt: 'Just now',
    };

    try {
      const created = await insertRfq(rfq);
      res.status(201).json({ rfq: created });
    } catch {
      res.status(500).json({ error: 'Unable to save RFQ.' });
    }
  });

  app.post('/api/shipments', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid dispatch payload.' });
      return;
    }

    const corridor = readString(body, 'corridor', 140);
    const clientName = readString(body, 'client', 140);
    const rawMode = body.mode;
    const mode: ShipmentRecord['mode'] =
      typeof rawMode === 'string' && ALLOWED_MODES.has(rawMode as ShipmentRecord['mode'])
        ? (rawMode as ShipmentRecord['mode'])
        : 'Ocean';

    if (!corridor || !clientName) {
      res.status(400).json({ error: 'Corridor and consignee client are required.' });
      return;
    }

    const rawVal = Number(body.valueUsd);
    if (!Number.isFinite(rawVal) || rawVal < 1) {
      res.status(400).json({ error: 'Cargo value must be a positive USD figure.' });
      return;
    }
    const valueUsd = clampInteger(rawVal, 1, 100000000, 1000);

    const originHub = corridor.split('→')[0]?.trim() || 'Origin Consolidation Terminal';
    const etaDate = new Date(Date.now() + 14 * 86400000);
    const formattedEta = etaDate.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    });

    const shipment: ShipmentRecord = {
      id: `SHP-${crypto.randomInt(8850, 9899)}`,
      corridor,
      mode,
      client: clientName,
      cargoSummary: readString(body, 'cargoSummary', 120) || 'Consolidated Freight Batch',
      valueUsd,
      status: 'Loading',
      eta: formattedEta,
      carrierRef: `KX-${mode.toUpperCase()}-${crypto.randomInt(100, 999)}`,
      trackingStage: 'Processing',
      milestones: [
        {
          stage: 'Processing',
          location: `${originHub} Consolidation Yard`,
          timestamp: 'Just now',
          detail: `Consignment booked via ${mode} freight ledger; pre-shipment inspection scheduled.`,
        },
      ],
    };

    try {
      const created = await insertShipment(shipment);
      res.status(201).json({ shipment: created });
    } catch {
      res.status(500).json({ error: 'Unable to record shipment dispatch.' });
    }
  });

  app.post('/api/messages', requirePortalAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid message payload.' });
      return;
    }

    const subject = readString(body, 'subject', 140);
    const text = readMultiline(body, 'body', 1200);
    if (!subject || !text) {
      res.status(400).json({ error: 'Subject and message body are required.' });
      return;
    }

    const session = req.portalSession;
    const roleLabel = session ? ROLE_LABELS[session.role] : 'Trade Participant';
    const sender = session?.email || roleLabel;

    const msg: PortalMessage = {
      id: `msg-${Date.now()}-${crypto.randomInt(10, 99)}`,
      sender,
      roleLabel,
      subject,
      body: text,
      timestamp: 'Just now',
    };

    try {
      const created = await insertMessage(msg);
      res.status(201).json({ message: created });
    } catch {
      res.status(500).json({ error: 'Unable to send Trade Desk message.' });
    }
  });

  app.post('/api/orders', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid purchase order payload.' });
      return;
    }

    const company = readString(body, 'company', 140);
    const contactName = readString(body, 'contactName', 100);
    const email = readString(body, 'email', 254);
    const destination = readString(body, 'destination', 160);
    const rawIncoterm = body.incoterm;
    const rawPayment = body.paymentMethod;

    if (!company || !contactName || !destination || !isValidCorporateEmail(email)) {
      res.status(400).json({ error: 'Complete all shipping fields with a valid corporate email.' });
      return;
    }

    const incoterm =
      typeof rawIncoterm === 'string' && ALLOWED_CHECKOUT_INCOTERMS.has(rawIncoterm)
        ? rawIncoterm
        : 'CIF';
    const paymentMethod =
      typeof rawPayment === 'string' && ALLOWED_PAYMENT_METHODS.has(rawPayment)
        ? rawPayment
        : 'Escrow Wire';

    const rawItems = body.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
      res.status(400).json({ error: 'Purchase order must contain 1 to 50 line items.' });
      return;
    }

    const requestedLines: { productId: string; quantity: number }[] = [];
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        res.status(400).json({ error: 'Invalid cart item format.' });
        return;
      }
      const rec = entry as Record<string, unknown>;
      const pid = typeof rec.productId === 'string' ? rec.productId.trim() : '';
      const qty = Number(rec.quantity);
      if (!/^[A-Za-z0-9_-]{3,48}$/.test(pid) || !Number.isFinite(qty) || qty < 1) {
        res.status(400).json({ error: 'Invalid product ID or quantity in order.' });
        return;
      }
      requestedLines.push({
        productId: pid,
        quantity: clampInteger(qty, 1, 1000000, 1),
      });
    }

    try {
      const catalogMap = await findProductsByIds(requestedLines.map((l) => l.productId));
      const authoritativeItems: CartItem[] = [];
      for (const line of requestedLines) {
        const product = catalogMap.get(line.productId);
        if (!product) {
          res.status(400).json({ error: `Catalog SKU "${line.productId}" is unavailable.` });
          return;
        }
        authoritativeItems.push({
          product,
          quantity: Math.max(product.moq, line.quantity),
        });
      }

      const subtotal = authoritativeItems.reduce(
        (sum, item) => sum + item.product.unitPrice * item.quantity,
        0
      );
      const freightFee = Math.round(subtotal * 0.045 + 480);
      const total = subtotal + freightFee;

      const orderNumber = `KX-PO-${crypto.randomInt(104000, 994000)}`;
      const order: TradeOrder = {
        orderNumber,
        createdAt: new Date().toUTCString(),
        company,
        contactName,
        email,
        destination,
        incoterm,
        paymentMethod,
        items: authoritativeItems,
        subtotal,
        freightFee,
        total,
      };

      const origin = authoritativeItems[0]?.product.origin || 'Origin Hub';
      const leadDays = Math.max(7, ...authoritativeItems.map((i) => i.product.leadTimeDays));
      const etaDate = new Date(Date.now() + leadDays * 86400000);
      const formattedEta = etaDate.toLocaleDateString('en-US', {
        month: 'short',
        day: '2-digit',
        year: 'numeric',
      });

      const shipment: ShipmentRecord = {
        id: `SHP-${crypto.randomInt(8850, 9899)}`,
        corridor: `${origin} → ${destination}`,
        mode: incoterm === 'DDP' ? 'Air' : 'Ocean',
        client: company,
        cargoSummary: `${authoritativeItems.length} SKU batch (${orderNumber})`,
        valueUsd: total,
        status: 'Loading',
        eta: formattedEta,
        carrierRef: `${orderNumber} · ESCROW ALLOCATED`,
        trackingStage: 'Processing',
        milestones: [
          {
            stage: 'Processing',
            location: `${origin} Consolidation Hub`,
            timestamp: 'Just now',
            detail: `Purchase Order ${orderNumber} (${incoterm}) verified; container allocation queued.`,
          },
        ],
      };

      const result = await insertOrderWithShipment(order, shipment);
      res.status(201).json(result);
    } catch {
      res.status(500).json({ error: 'Unable to commit purchase order.' });
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KUNTIX server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
