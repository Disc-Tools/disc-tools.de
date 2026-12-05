const donationForm = document.getElementById('donation-form');
const donationAmount = document.getElementById('donation-amount');
const donationMessage = document.getElementById('donation-message');
const donationSubmit = document.getElementById('donation-submit');
const donationStatus = document.getElementById('donation-status');
const donationAmountButtons = [...document.querySelectorAll('[data-amount-cents]')];
const donationCheckoutEndpoint = '/api/donations/checkout';

function setDonationStatus(message, isError = false) {
    donationStatus.textContent = message;
    donationStatus.dataset.error = String(isError);
    donationStatus.hidden = false;
}

donationAmountButtons.forEach(button => {
    button.addEventListener('click', () => {
        donationAmount.value = (Number(button.dataset.amountCents) / 100).toFixed(2);
        donationAmountButtons.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
        donationStatus.hidden = true;
    });
});

donationAmount.addEventListener('input', () => {
    donationAmountButtons.forEach(button => button.setAttribute('aria-pressed', 'false'));
    donationStatus.hidden = true;
});

donationForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!donationAmount.reportValidity()) return;

    try {
        const authResponse = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
        const auth = authResponse.ok ? await authResponse.json() : null;
        if (!auth?.authenticated || !/^\d{17,20}$/.test(auth.user?.id || '')) {
            setDonationStatus('Sign in with Discord before donating.', true);
            document.getElementById('account-link')?.focus();
            return;
        }
    } catch {
        setDonationStatus('Could not verify your login. Please try again.', true);
        return;
    }

    const amountCents = Math.round(donationAmount.valueAsNumber * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents < 100 || amountCents > 50000) {
        setDonationStatus('Choose an amount between €1.00 and €500.00.', true);
        return;
    }

    donationSubmit.disabled = true;
    donationSubmit.textContent = 'Opening secure checkout…';
    setDonationStatus('Connecting to Stripe…');
    try {
        const response = await fetch(donationCheckoutEndpoint, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ amountCents, message: donationMessage.value })
        });
        const result = await response.json();
        if (!response.ok || !result.url) throw new Error(result.error || 'Could not start checkout. Please try again.');
        window.location.assign(result.url);
    } catch (error) {
        setDonationStatus(error.message || 'Could not start checkout. Please try again.', true);
        donationSubmit.disabled = false;
        donationSubmit.textContent = 'Continue to secure Stripe checkout';
    }
});
