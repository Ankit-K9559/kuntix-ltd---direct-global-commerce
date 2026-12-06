import { useCallback, useEffect, useState } from 'react';
import { AuthAndPortalModal } from './components/AuthAndPortalModal';
import { CheckoutModal } from './components/CheckoutModal';
import { FreightStory } from './components/FreightStory';
import { HeroSection } from './components/HeroSection';
import { MarketplaceSection } from './components/MarketplaceSection';
import { Navbar } from './components/Navbar';
import { OpeningIntro } from './components/OpeningIntro';
import { ParticleFooter } from './components/ParticleFooter';
import { ServicesAndProcess } from './components/ServicesAndProcess';
import { TrustAndContact } from './components/TrustAndContact';
import {
  INITIAL_MESSAGES,
  INITIAL_PRODUCTS,
  INITIAL_RFQS,
  INITIAL_SHIPMENTS,
} from './data/mockCommerce';
import {
  createPortalSession,
  fetchCommerceSnapshot,
  fetchPortalWorkspace,
  persistMessage,
  persistOrder,
  persistProduct,
  persistRfq,
  persistShipment,
} from './services/commerceApi';
import {
  CartItem,
  PortalMessage,
  PortalRole,
  Product,
  RfqRecord,
  ShipmentRecord,
  TradeOrder,
} from './types/commerce';

export default function App() {
  const [products, setProducts] = useState<Product[]>(INITIAL_PRODUCTS);
  const [shipments, setShipments] = useState<ShipmentRecord[]>(INITIAL_SHIPMENTS);
  const [rfqs, setRfqs] = useState<RfqRecord[]>(INITIAL_RFQS);
  const [messages, setMessages] = useState<PortalMessage[]>(INITIAL_MESSAGES);
  const [cart, setCart] = useState<CartItem[]>([]);

  const [cartOpen, setCartOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);
  const [signedInRole, setSignedInRole] = useState<PortalRole | null>(null);
  const [portalToken, setPortalToken] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState('');
  const [prefillRfqSku, setPrefillRfqSku] = useState<string | undefined>(undefined);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  useEffect(() => {
    let active = true;
    fetchCommerceSnapshot()
      .then((snapshot) => {
        if (!active) return;
        setProducts(snapshot.products);
        setShipments(snapshot.shipments);
        setRfqs(snapshot.rfqs);
      })
      .catch(() => {
        // Keep seeded state visible if initial hydration fails transiently
      });
    return () => {
      active = false;
    };
  }, []);

  const handleOpenPortalOrAuth = () => {
    if (signedInRole && portalToken) {
      setPortalOpen(true);
    } else {
      setAuthOpen(true);
    }
  };

  const handleAddToCart = (product: Product, qty: number) => {
    setCart((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + qty }
            : item
        );
      }
      return [...prev, { product, quantity: qty }];
    });
    showToast(`Added ${qty} × ${product.sku} to Quote Cart.`);
  };

  const handleUpdateCartQty = (productId: string, qty: number) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId ? { ...item, quantity: qty } : item
      )
    );
  };

  const handleRemoveCartItem = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const handleCompleteOrder = async (order: TradeOrder) => {
    try {
      const saved = await persistOrder(order);
      setShipments((prev) => [saved.shipment, ...prev]);
      setCart([]);
      showToast(`Purchase Order ${saved.order.orderNumber} committed to Trade Ledger.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not commit order to server.';
      showToast(msg);
    }
  };

  const handleQuickRfq = (product: Product) => {
    setPrefillRfqSku(`${product.name} (${product.sku})`);
    const el = document.getElementById('contact');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const handleContactRfqSubmit = async (payload: {
    name: string;
    company: string;
    email: string;
    corridor: string;
    details: string;
  }) => {
    try {
      const created = await persistRfq({
        title: payload.details.slice(0, 56) || 'Custom Corridor Quote Request',
        buyer: payload.company,
        category: 'Custom',
        quantity: 'Per Specification',
        targetPriceUsd: 0,
        destination: payload.corridor,
      });
      setRfqs((prev) => [created, ...prev]);
      showToast(`RFQ ${created.id} submitted to KUNTIX Trade Desk.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to submit RFQ.';
      showToast(msg);
    }
  };

  const handleSignIn = async (role: PortalRole, email: string) => {
    try {
      const session = await createPortalSession(role, email);
      setPortalToken(session.token);
      setSignedInRole(session.role);
      setUserEmail(session.email);
      setAuthOpen(false);
      setPortalOpen(true);
      showToast(`Signed in to ${session.role.toUpperCase()} workspace.`);

      const portalData = await fetchPortalWorkspace(session.token);
      setProducts(portalData.products);
      setShipments(portalData.shipments);
      setRfqs(portalData.rfqs);
      setMessages(portalData.messages);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to open portal session.';
      showToast(msg);
    }
  };

  const handleSignOut = () => {
    setPortalToken(null);
    setSignedInRole(null);
    setPortalOpen(false);
    setMessages(INITIAL_MESSAGES);
    showToast('Signed out of KUNTIX Trade Portal.');
  };

  const handleCreateProduct = async (product: Product) => {
    if (!portalToken) {
      showToast('Sign in to publish marketplace SKUs.');
      return;
    }
    try {
      const created = await persistProduct(portalToken, {
        name: product.name,
        category: product.category,
        origin: product.origin,
        unitPrice: product.unitPrice,
        moq: product.moq,
      });
      setProducts((prev) => [created, ...prev]);
      showToast(`Published ${created.sku} to live KUNTIX Marketplace.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to publish SKU.';
      showToast(msg);
    }
  };

  const handleCreateRfq = async (rfq: RfqRecord) => {
    try {
      const created = await persistRfq({
        title: rfq.title,
        buyer: rfq.buyer,
        category: rfq.category,
        quantity: rfq.quantity,
        targetPriceUsd: rfq.targetPriceUsd,
        destination: rfq.destination,
      });
      setRfqs((prev) => [created, ...prev]);
      showToast(`Submitted ${created.id} to verified manufacturers.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to submit RFQ.';
      showToast(msg);
    }
  };

  const handleSendMessage = async (msg: PortalMessage) => {
    if (!portalToken) {
      showToast('Sign in to send Trade Desk messages.');
      return;
    }
    try {
      const created = await persistMessage(portalToken, {
        subject: msg.subject,
        body: msg.body,
      });
      setMessages((prev) => [created, ...prev]);
      showToast('Dispatch note sent to KUNTIX Trade Desk.');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to send message.';
      showToast(errMsg);
    }
  };

  const handleAddShipment = async (shipment: ShipmentRecord) => {
    try {
      const created = await persistShipment({
        corridor: shipment.corridor,
        mode: shipment.mode,
        client: shipment.client,
        cargoSummary: shipment.cargoSummary,
        valueUsd: shipment.valueUsd,
      });
      setShipments((prev) => [created, ...prev]);
      showToast(`Logged dispatch ${created.id} (${created.corridor}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to log dispatch.';
      showToast(msg);
    }
  };

  const cartItemCount = cart.length;

  return (
    <div className="min-h-screen bg-[#0b1519] text-[#f5f3ec]">
      <OpeningIntro />

      <Navbar
        cartCount={cartItemCount}
        signedInRole={signedInRole}
        onOpenCart={() => setCartOpen(true)}
        onOpenPortal={handleOpenPortalOrAuth}
      />

      <main>
        <HeroSection onOpenPortal={handleOpenPortalOrAuth} />

        <FreightStory />

        <ServicesAndProcess />

        <MarketplaceSection
          products={products}
          shipments={shipments}
          onAddToCart={handleAddToCart}
          onQuickRfq={handleQuickRfq}
          onAddShipment={handleAddShipment}
        />

        <TrustAndContact
          prefillSku={prefillRfqSku}
          onSubmitRfq={handleContactRfqSubmit}
        />
      </main>

      <ParticleFooter />

      <CheckoutModal
        open={cartOpen}
        items={cart}
        onClose={() => setCartOpen(false)}
        onUpdateQty={handleUpdateCartQty}
        onRemoveItem={handleRemoveCartItem}
        onCompleteOrder={handleCompleteOrder}
      />

      <AuthAndPortalModal
        authOpen={authOpen}
        portalOpen={portalOpen}
        signedInRole={signedInRole}
        userEmail={userEmail}
        products={products}
        shipments={shipments}
        rfqs={rfqs}
        messages={messages}
        onCloseAuth={() => setAuthOpen(false)}
        onClosePortal={() => setPortalOpen(false)}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onCreateProduct={handleCreateProduct}
        onCreateRfq={handleCreateRfq}
        onSendMessage={handleSendMessage}
        onNotify={showToast}
      />

      <div className={`kx-toast ${toast ? 'show' : ''}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}
