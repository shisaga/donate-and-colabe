'use client';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Flame, Swords } from 'lucide-react';
import { Modal } from './brut';
import { api } from '@/lib/client';
import { toBase, formatMoney, currencyOf } from '@/lib/money';
import { useMoney } from '@/lib/currency';

function loadRazorpayScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('Razorpay is only available in the browser'));
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(true), { once: true });
      existing.addEventListener('error', () => reject(new Error('Could not load Razorpay checkout')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => reject(new Error('Could not load Razorpay checkout'));
    document.body.appendChild(script);
  });
}

function openRazorpayModal({ key, order_id, amount, currency, description, name, email }) {
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay({
      key,
      amount,
      currency,
      name: 'PayToTrend',
      description,
      order_id,
      prefill: { name: name || '', email: email || '' },
      theme: { color: '#FF5DA2' },
      handler: (response) => resolve(response),
      modal: {
        ondismiss: () => {
          const err = new Error('Payment cancelled');
          err.cancelled = true;
          reject(err);
        },
      },
    });
    rzp.on('payment.failed', (resp) => {
      reject(new Error(resp?.error?.description || 'Payment failed'));
    });
    rzp.open();
  });
}

export default function InvestModal({ open, onClose, listing, onDone, onSignIn, user, mode = 'SELF_PAY', targetRank = 1 }) {
  const { currency: displayCurrency, money } = useMoney();
  const [international, setInternational] = useState(false);
  const currency = international ? 'USD' : displayCurrency;
  const conf = currencyOf(currency);
  const chips = conf.chips;
  const local = value => formatMoney(value, currency);
  const [amount, setAmount] = useState('');
  const [loading, setLoading] = useState(false);
  const [quote, setQuote] = useState(null);
  const [balance, setBalance] = useState(0);
  const [requestId, setRequestId] = useState('');
  const [identities, setIdentities] = useState([]);
  const [publicBooster, setPublicBooster] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    setPublicBooster('');
    setInternational(false);
    setIdentities([]);
    setBalance(0);
    if (!user) return;
    api('/me/boost-identities').then(d => { if (active) setIdentities(d.choices); }).catch(() => {});
    setRequestId(crypto.randomUUID());
    api('/me/wallet').then(w => { if (active) setBalance(w.balance); }).catch(() => {});
    return () => { active = false; };
  }, [open, listing?.id, user?.id]);
  const [rank, setRank] = useState(targetRank);
  const [quoteError, setQuoteError] = useState(false);
  const minimum = value => Math.max(1, Math.ceil((value - 0.5) / conf.rateToInr));
  useEffect(() => { if (open) setRank(targetRank); }, [open, targetRank]);
  useEffect(() => {
    if (!open || !listing) return;
    let active = true;
    setQuote(null);
    setQuoteError(false);
    setAmount('');
    api('/challenge/quote?category=' + encodeURIComponent(listing.category) + '&listingId=' + listing.id + '&targetRank=' + rank)
      .then(t => {
        if (!active) return;
        setQuote(t);
        setAmount(String(minimum(t.minBid)));
      })
      .catch(() => { if (active) setQuoteError(true); });
    return () => { active = false; };
  }, [open, listing, rank, currency, international]);

  if (!listing) return null;

  const fan = mode === 'FAN' || mode === 'DONATION' || mode === 'FAN_BOOST';
  const guest = fan && !user;
  const amt = Number(amount);
  const charge = Number.isSafeInteger(amt) && amt > 0 ? toBase(amt, currency) : 0;
  const valid = quote && charge >= quote.minBid && Number.isSafeInteger(charge * 100);
  const holder = quote?.currentHolder;
  const currentRank = quote?.myRank || listing.categoryRank || listing.rank;
  const targetMet = currentRank && currentRank <= rank;

  const finish = (d) => {
    if (d.newRank === 1) toast.success(fan ? `🏆 You pushed ${listing.name} to #1!` : `🏆 YOU ARE #1 — ${listing.name} took the top spot!`);
    else if (d.missedTarget) toast.success(`Now #${d.newRank}. The rankings changed during checkout.`);
    else toast.success(fan ? `🔥 Fan boost paid — ${listing.name} is now #${d.newRank}!` : `🔥 ${local(amt)} paid — you are now #${d.newRank}!`);
    onDone({
      ...listing,
      newRank: d.newRank,
      investedAmount: d.baseAmount || amt,
      raised: d.totalRaised,
      kind: fan ? 'FAN' : 'SELF_PAY',
      movedUp: d.movedUp,
    });
    onClose();
  };

  const checkGuest = async () => {
    setLoading(true);
    try {
      const result = await api('/guest/boost/check',{method:'POST',body:{listingId:listing.id}});
      if (result.receipts.length) {
        toast.success('Boost confirmed. Rankings updated.');
        onDone({...listing, raised:result.receipts.at(-1).totalRaised, kind:'FAN'});
        onClose();
      } else toast.message('No new payment confirmed. If debited, check again here before paying again.');
    } catch (e) { toast.error(e.message); }
    finally { setLoading(false); }
  };

  const submit = async (wallet = false) => {
    if (!valid) return;
    setLoading(true);
    const payload = {
      listingId: listing.id,
      amount: amt,
      currency,
      checkoutCurrency: international && !wallet ? 'USD' : 'INR',
      kind: fan ? 'FAN' : 'SELF_PAY',
      targetRank: rank,
      plan: 'weekly',
      publicBooster: guest ? '' : publicBooster,
    };

    try {
      if (wallet) {
        const result = await api('/create-order', {
          method: 'POST', body: { ...payload, method: 'wallet', requestId },
        });
        finish(result);
        return;
      }
      const order = await api(guest ? '/guest/boost/order' : '/create-order', { method: 'POST', body: payload });
      if (order.currency !== payload.checkoutCurrency || order.amount !== (international ? amt : charge) * 100) {
        throw new Error('The checkout amount changed. Please review your boost again.');
      }
      await loadRazorpayScript();
      const key = order.key_id || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
      if (!key) throw new Error('Razorpay key is missing');
      const checkout = await openRazorpayModal({
        key,
        order_id: order.order_id,
        amount: order.amount,
        currency: order.currency,
        description: fan
          ? `Fan boost #${rank} — ${listing.name}`
          : `Take #${rank} — ${listing.name}`,
        name: user?.name,
        email: user?.email,
      });
      const verified = await api(guest ? '/guest/boost/verify' : '/verify-payment', {
        method: 'POST',
        body: {
          razorpay_payment_id: checkout.razorpay_payment_id,
          razorpay_order_id: checkout.razorpay_order_id,
          razorpay_signature: checkout.razorpay_signature,
        },
      });
      finish(verified);
    } catch (e) {
      if (e.cancelled) {
        toast.message('Checkout closed. If debited, check your payment before trying again.');
      } else {
        toast.error(e.message);
      }
      if (e.status === 409) {
        api(`/challenge/quote?category=${listing.category}&listingId=${listing.id}&targetRank=${rank}`)
          .then(t => { setQuote(t); setAmount(String(minimum(t.minBid))); })
          .catch(() => { });
      }
    } finally { setLoading(false); }
  };

  return (
    <Modal open={open} onClose={loading ? undefined : onClose} wide title={guest ? 'Guest boost' : fan ? 'Fan boost' : 'Review your boost'}>
      <div className="space-y-4">
        {guest && <div className="text-sm font-semibold">
          No login needed. Your boost will appear as Anonymous.
          {' '}<button className="underline" disabled={loading} onClick={onSignIn}>Sign in to show your name</button>
        </div>}
        <div className="brut p-4 bg-black text-white">
          <div className="flex items-center gap-2 font-bold text-[#FFE156]">
            <Swords size={18}/> Choose a target in {listing.category}
          </div>
          <div className="grid grid-cols-5 gap-2 my-4">
            {[1,2,3,4,5].map(n => (
              <button key={n} className="py-2 border-2 rounded-lg font-bold" disabled={loading || (currentRank && n > currentRank)}
                aria-pressed={rank === n} style={{ background: rank === n ? '#FFE156' : '', color: rank === n ? 'black' : '', opacity: currentRank && n > currentRank ? .5 : 1 }}
                onClick={() => setRank(n)}>#{n}</button>
            ))}
          </div>
          {quoteError ? <p>Couldn’t load the current ranking. Please reopen this window.</p> :
            !quote ? <p>Checking the board…</p> : targetMet
              ? <p>Already at #{currentRank}. An extra boost is optional.</p>
              : <p>{holder?.name || 'Open spot'} · Minimum boost for #{rank} is {formatMoney(quote.minBid, 'INR')}.</p>}
        </div>

        <div className="brut p-4 flex items-center gap-3 bg-[#FFE156]">
          {listing.image
            ? <img src={listing.image} alt={listing.name} className="w-12 h-12 brut object-cover bg-white" />
            : <div className="w-12 h-12 brut bg-white flex items-center justify-center text-2xl">{listing.logo}</div>}
          <div className="min-w-0">
            <div className="font-comic text-xl sm:text-2xl leading-none break-all">{listing.name}</div>
            <div className="text-xs font-bold uppercase">
              {listing.category} • currently #{currentRank || '—'} • {money(listing.raised || quote?.myAmount || 0)}
            </div>
          </div>
        </div>

        <fieldset className="space-y-2" disabled={loading}>
          <legend className="text-xs font-bold uppercase">Checkout</legend>
          <div className="flex gap-2 flex-wrap">
            {[false,true].map(usd=><button key={String(usd)} type="button" aria-pressed={international===usd}
              className={'brut-btn px-3 py-2 text-sm '+(international===usd?'bg-[#FFE156]':'bg-white')}
              onClick={()=>{if (international!==usd) {setQuote(null); setAmount(''); setInternational(usd);}}}>
              {usd?'PayPal · USD':'Razorpay · INR'}
            </button>)}
          </div>
          {international && <p className="text-xs font-semibold">
            For overseas buyers. Choose PayPal in Razorpay Checkout if available. Each US dollar adds ₹{conf.rateToInr} to the ranking. PayPal may charge for currency conversion.
          </p>}
        </fieldset>
        <div>
          <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
            <div className="text-xs font-bold uppercase">Your boost ({currency}) · Minimum {quote ? local(minimum(quote.minBid)) : '…'}</div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(chips || []).slice(0, 6).map(c => (
              <button key={c} disabled={loading} onClick={() => setAmount(String(c))}
                className={`brut-btn px-3 py-2 text-sm ${String(c) === String(amount) ? 'is-pink bg-[#FF5DA2] text-white' : 'is-light bg-white'}`}>
                {local(c)}
              </button>
            ))}
          </div>
          <input type="number" aria-label="Boost amount" disabled={loading} min={1} value={amount} onChange={e => setAmount(e.target.value)}
            className="brut w-full p-3 mt-3 outline-none font-comic text-2xl" />
        </div>

        {!guest && <div className="space-y-2">
          <label className="block text-sm font-bold" htmlFor="boost-credit">Show my boost as</label>
          <select id="boost-credit" className="brut p-3 w-full bg-white font-bold" disabled={loading}
            value={publicBooster} onChange={e=>setPublicBooster(e.target.value)}>
            <option value="">Anonymous</option>
            {identities.map(label=><option key={label} value={label}>{label}</option>)}
          </select>
          <p className="text-xs font-semibold">{publicBooster
            ? 'This name and your public boost total will appear on this listing. Your latest choice labels all your public boosts here.'
            : 'The amount is public. Your name stays hidden.'}</p>
        </div>}
        <div className="brut p-4 bg-[#4DD4E6] space-y-1 text-sm font-bold">
          <div className="flex justify-between"><span>New ranking total</span><span>{money((quote?.myAmount || 0) + charge)}</span></div>
          <div className="flex justify-between text-xl pt-2 border-t-2 border-black"><span>Razorpay charge</span><span>{international ? local(amt)+' USD' : formatMoney(charge, 'INR')}</span></div>
        </div>
        <p className="text-xs font-semibold">
          Boosts count toward category rank and active events. Rankings can change.
          {guest ? ' If checkout is interrupted, reopen Boost here and check your payment before trying again.' : ' Check pending payments in My stats before paying again.'}
          {' '}Owners have 24 hours from listing or first joining a live event to remove their entry. Removal refunds every boost to its original payment method. Bank processing can take several working days.
        </p>
        <div className="flex justify-end flex-wrap gap-3">
          <button onClick={onClose} disabled={loading} className="brut-btn px-4 py-2 is-light">Cancel</button>
          {!guest && !international && balance > 0 && <button disabled={loading || !valid || balance < charge || !requestId}
            className="brut-btn py-2 px-3 bg-[#A0F04D] disabled:opacity-50" onClick={() => submit(true)}>
            Pay {formatMoney(charge, 'INR')} from wallet ({formatMoney(balance, 'INR')} available)
          </button>}
          <button onClick={() => submit()} disabled={loading || !valid} className="brut-btn px-5 py-3 bg-[#FF5DA2] inline-flex items-center gap-2 disabled:opacity-50">
            <Flame size={18} strokeWidth={3} />
            {loading ? 'Processing...' : international ? 'Continue · '+local(amt)+' USD' : 'Pay ' + formatMoney(charge, 'INR')}
          </button>
        </div>
        {guest && <button className="underline text-sm font-semibold" disabled={loading} onClick={checkGuest}>
          Check pending guest payment
        </button>}
      </div>
    </Modal>
  );
}
