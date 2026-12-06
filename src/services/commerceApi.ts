import type {
  PortalMessage,
  PortalRole,
  Product,
  RfqRecord,
  ShipmentRecord,
  TradeOrder,
} from '../types/commerce';

export interface CommerceDataResponse {
  products: Product[];
  shipments: ShipmentRecord[];
  rfqs: RfqRecord[];
}

export interface PortalDataResponse extends CommerceDataResponse {
  messages: PortalMessage[];
}

export interface PortalSessionResponse {
  token: string;
  role: PortalRole;
  email: string;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function fetchCommerceSnapshot(): Promise<CommerceDataResponse> {
  return requestJson<CommerceDataResponse>('/api/commerce');
}

export function createPortalSession(
  role: PortalRole,
  email: string
): Promise<PortalSessionResponse> {
  return requestJson<PortalSessionResponse>('/api/auth/session', {
    method: 'POST',
    body: JSON.stringify({ role, email }),
  });
}

export function fetchPortalWorkspace(token: string): Promise<PortalDataResponse> {
  return requestJson<PortalDataResponse>('/api/portal/data', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function persistProduct(
  token: string,
  payload: {
    name: string;
    category: Product['category'];
    origin: string;
    unitPrice: number;
    moq: number;
  }
): Promise<Product> {
  const res = await requestJson<{ product: Product }>('/api/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  return res.product;
}

export async function persistRfq(payload: {
  title: string;
  buyer: string;
  category: string;
  quantity: string;
  targetPriceUsd: number;
  destination: string;
}): Promise<RfqRecord> {
  const res = await requestJson<{ rfq: RfqRecord }>('/api/rfqs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.rfq;
}

export async function persistShipment(payload: {
  corridor: string;
  mode: ShipmentRecord['mode'];
  client: string;
  cargoSummary: string;
  valueUsd: number;
}): Promise<ShipmentRecord> {
  const res = await requestJson<{ shipment: ShipmentRecord }>('/api/shipments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.shipment;
}

export async function persistMessage(
  token: string,
  payload: { subject: string; body: string }
): Promise<PortalMessage> {
  const res = await requestJson<{ message: PortalMessage }>('/api/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  return res.message;
}

export async function persistOrder(order: TradeOrder): Promise<{
  order: TradeOrder;
  shipment: ShipmentRecord;
}> {
  return requestJson<{ order: TradeOrder; shipment: ShipmentRecord }>('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      company: order.company,
      contactName: order.contactName,
      email: order.email,
      destination: order.destination,
      incoterm: order.incoterm,
      paymentMethod: order.paymentMethod,
      items: order.items.map((item) => ({
        productId: item.product.id,
        quantity: item.quantity,
      })),
    }),
  });
}
