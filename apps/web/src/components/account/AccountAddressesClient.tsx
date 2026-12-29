'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import {
  buildAddressEditPayload,
  createAccountAddress,
  deleteAccountAddress,
  describeAccountError,
  fetchAccountAddresses,
  updateAccountAddress,
  type AccountAddress,
  type AccountAddressInput,
} from '@/lib/account-api'
import {
  findCountryByCode,
  OTHER_COUNTRIES,
  PRIMARY_COUNTRIES,
} from '@/lib/countries'
import {
  CA_PROVINCES,
  PAYMENT_ADDRESS_MAX_LENGTHS,
  PAYMENT_CONTACT_LIMITS,
  codePointLength,
  normalizeCheckoutPhoneToE164,
  validateCheckoutAddress,
  type CheckoutAddressErrors,
} from '@/lib/checkout-validation'
import { states } from '@/lib/us-states'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { PhoneNumberInput } from '@/components/checkout/PhoneNumberInput'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input, Select } from '@/components/ui/Input'

type AddressFieldErrorKey =
  | keyof CheckoutAddressErrors
  | 'address_name'
  | 'company'
type AddressFieldErrors = Partial<Record<AddressFieldErrorKey, string>>

const LABEL_FORBIDDEN_RE = /[\u0000-\u001f\u007f"<>]|\p{Extended_Pictographic}|[\u2600-\u27BF\uFE0F\u200D]/u

function validateAddressBookForm(form: AddressFormState): AddressFieldErrors {
  const errors: AddressFieldErrors = {
    ...validateCheckoutAddress(
      {
        first_name: form.first_name,
        last_name: form.last_name,
        address_1: form.address_1,
        address_2: form.address_2,
        city: form.city,
        province: form.province,
        postal_code: form.postal_code,
        country_code: form.country_code,
        phone: form.phone,
      },
      { postalRequiredMode: 'us_ca', kind: 'shipping' }
    ),
  }
  const cleanLabel = form.address_name.trim()
  if (cleanLabel && (codePointLength(cleanLabel) > 100 || LABEL_FORBIDDEN_RE.test(cleanLabel))) {
    errors.address_name = 'Enter a valid address label (100 characters or fewer).'
  }
  const cleanCompany = form.company.trim()
  if (cleanCompany && (codePointLength(cleanCompany) > 100 || LABEL_FORBIDDEN_RE.test(cleanCompany))) {
    errors.company = 'Enter a valid company name (100 characters or fewer).'
  }
  return errors
}

interface AddressFormState {
  address_name: string
  first_name: string
  last_name: string
  company: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  country_code: string
  phone: string
  is_default_shipping: boolean
  is_default_billing: boolean
}

const EMPTY_FORM: AddressFormState = {
  address_name: '',
  first_name: '',
  last_name: '',
  company: '',
  address_1: '',
  address_2: '',
  city: '',
  province: '',
  postal_code: '',
  country_code: 'US',
  phone: '',
  is_default_shipping: false,
  is_default_billing: false,
}

function addressToForm(addr: AccountAddress): AddressFormState {
  return {
    address_name: addr.address_name ?? '',
    first_name: addr.first_name ?? '',
    last_name: addr.last_name ?? '',
    company: addr.company ?? '',
    address_1: addr.address_1 ?? '',
    address_2: addr.address_2 ?? '',
    city: addr.city ?? '',
    province: addr.province ?? '',
    postal_code: addr.postal_code ?? '',
    country_code: (addr.country_code || 'US').toUpperCase(),
    phone: addr.phone ?? '',
    is_default_shipping: Boolean(addr.is_default_shipping),
    is_default_billing: Boolean(addr.is_default_billing),
  }
}

export function AddressesContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const [addresses, setAddresses] = useState<AccountAddress[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingOriginal, setEditingOriginal] = useState<AccountAddress | null>(null)
  const [form, setForm] = useState<AddressFormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<AddressFieldErrors>({})

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busyAddressId, setBusyAddressId] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
    }
  }, [])

  const loadAddresses = useCallback(async () => {
    const seq = ++reqSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await fetchAccountAddresses()
      if (
        !mountedRef.current ||
        reqSeqRef.current !== seq ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      setAddresses(res.addresses)
    } catch (err) {
      if (
        !mountedRef.current ||
        reqSeqRef.current !== seq ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setError(describeAccountError(err))
    } finally {
      if (
        mountedRef.current &&
        reqSeqRef.current === seq &&
        activeCustomerIdRef.current === requestCustomerId
      ) {
        setLoading(false)
      }
    }
  }, [redirectToLogin])

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    reqSeqRef.current += 1
    setAddresses([])
    setFormOpen(false)
    setEditingId(null)
    setEditingOriginal(null)
    setForm(EMPTY_FORM)
    setFeedback(null)
    setError(null)
    setFormError(null)
    setFieldErrors({})
    setConfirmDeleteId(null)
    setBusyAddressId(null)
    void loadAddresses()
  }, [customer.id, loadAddresses])

  const openCreateForm = () => {
    setEditingId(null)
    setEditingOriginal(null)
    setForm({
      ...EMPTY_FORM,
      first_name: customer.first_name ?? '',
      last_name: customer.last_name ?? '',
      phone: customer.phone ?? '',
      is_default_shipping: addresses.length === 0,
      is_default_billing: addresses.length === 0,
    })
    setFormError(null)
    setFieldErrors({})
    setFeedback(null)
    setFormOpen(true)
  }

  const openEditForm = (addr: AccountAddress) => {
    setEditingId(addr.id)
    setEditingOriginal(addr)
    setForm(addressToForm(addr))
    setFormError(null)
    setFieldErrors({})
    setFeedback(null)
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setEditingOriginal(null)
    setFormError(null)
    setFieldErrors({})
  }

  const clearFieldError = (...keys: AddressFieldErrorKey[]) => {
    setFieldErrors((prev) => {
      let changed = false
      const next = { ...prev }
      for (const key of keys) {
        if (next[key]) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return

    const nextFieldErrors = validateAddressBookForm(form)
    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors)
      setFormError('Please review the highlighted fields before saving.')
      return
    }

    const countryCode = form.country_code.trim().toUpperCase()
    const normalizedPhone = normalizeCheckoutPhoneToE164(form.phone, countryCode)
    const normalizedForm: AddressFormState = {
      ...form,
      country_code: countryCode,
      phone: normalizedPhone,
    }

    setSaving(true)
    setFormError(null)
    setFieldErrors({})
    setFeedback(null)
    const requestCustomerId = activeCustomerIdRef.current

    try {
      if (editingId && editingOriginal) {
        const patchPayload = buildAddressEditPayload(editingOriginal, normalizedForm)
        await updateAccountAddress(editingId, patchPayload)
        if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
        setFeedback('Address updated.')
      } else {
        const createPayload: AccountAddressInput = {
          first_name: normalizedForm.first_name.trim(),
          last_name: normalizedForm.last_name.trim(),
          address_1: normalizedForm.address_1.trim(),
          city: normalizedForm.city.trim(),
          country_code: countryCode,
          phone: normalizedPhone,
          ...(normalizedForm.address_2.trim()
            ? { address_2: normalizedForm.address_2.trim() }
            : {}),
          ...(normalizedForm.province.trim()
            ? { province: normalizedForm.province.trim() }
            : {}),
          ...(normalizedForm.postal_code.trim()
            ? { postal_code: normalizedForm.postal_code.trim() }
            : {}),
          ...(normalizedForm.company.trim()
            ? { company: normalizedForm.company.trim() }
            : {}),
          ...(normalizedForm.address_name.trim()
            ? { address_name: normalizedForm.address_name.trim() }
            : {}),
          is_default_shipping: normalizedForm.is_default_shipping,
          is_default_billing: normalizedForm.is_default_billing,
        }
        await createAccountAddress(createPayload)
        if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
        setFeedback('New address saved to your address book.')
      }
      closeForm()
      await loadAddresses()
    } catch (err) {
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setFormError(describeAccountError(err))
    } finally {
      if (mountedRef.current && activeCustomerIdRef.current === requestCustomerId) {
        setSaving(false)
      }
    }
  }

  const handleSetDefault = async (
    addrId: string,
    field: 'is_default_shipping' | 'is_default_billing'
  ) => {
    if (busyAddressId) return
    const requestCustomerId = activeCustomerIdRef.current
    setBusyAddressId(addrId)
    setError(null)
    setFeedback(null)
    try {
      await updateAccountAddress(addrId, { [field]: true })
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      setFeedback(
        field === 'is_default_shipping'
          ? 'Default shipping address updated.'
          : 'Default billing address updated.'
      )
      await loadAddresses()
    } catch (err) {
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setError(describeAccountError(err))
    } finally {
      if (mountedRef.current && activeCustomerIdRef.current === requestCustomerId) {
        setBusyAddressId(null)
      }
    }
  }

  const handleDelete = async (addrId: string) => {
    if (busyAddressId) return
    const requestCustomerId = activeCustomerIdRef.current
    setBusyAddressId(addrId)
    setError(null)
    setFeedback(null)
    try {
      await deleteAccountAddress(addrId)
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      setConfirmDeleteId(null)
      setFeedback('Address removed from your address book.')
      await loadAddresses()
    } catch (err) {
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setError(describeAccountError(err))
    } finally {
      if (mountedRef.current && activeCustomerIdRef.current === requestCustomerId) {
        setBusyAddressId(null)
      }
    }
  }

  const us = form.country_code === 'US'
  const ca = form.country_code === 'CA'
  const regions = us ? states : ca ? CA_PROVINCES : null
  const provinceLabel = us
    ? 'State *'
    : ca
      ? 'Province *'
      : 'State / Province / Region (Optional)'
  const postalLabel = us
    ? 'ZIP Code *'
    : ca
      ? 'Postal Code *'
      : 'Postal Code (Optional)'

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E5E5] pb-6">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
            Delivery &amp; Billing
          </p>
          <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
            Address Book
          </h1>
          <p className="text-sm text-[#595959]">
            Save insured shipping and billing addresses for faster fine jewelry checkout.
          </p>
        </div>
        {!formOpen ? (
          <Button
            variant="primary"
            size="sm"
            onClick={openCreateForm}
            className="shrink-0 bg-[#0D0D0D] hover:bg-[#262626]"
          >
            + Add New Address
          </Button>
        ) : null}
      </div>

      {feedback ? <Alert variant="success">{feedback}</Alert> : null}
      {error ? <Alert variant="danger">{error}</Alert> : null}

      {/* Create / Edit Address Card */}
      {formOpen ? (
        <Card padding="lg" className="space-y-5 border-[#0D0D0D]/20">
          <div className="flex items-center justify-between gap-3 border-b border-[#E5E5E5] pb-4">
            <div>
              <h2 className="font-serif-luxury text-xl font-semibold text-[#0D0D0D]">
                {editingId ? 'Edit Saved Address' : 'Add a New Address'}
              </h2>
              <p className="text-xs text-[#595959] mt-0.5">
                All 249 ISO-3166 countries and territories supported for insured worldwide delivery.
              </p>
            </div>
            <button
              type="button"
              onClick={closeForm}
              className="text-xs font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
            >
              Cancel
            </button>
          </div>

          {formError ? <Alert variant="danger">{formError}</Alert> : null}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                id="addr-label"
                label="Address Label (Optional)"
                placeholder="Home, Office, Atelier…"
                maxLength={100}
                error={fieldErrors.address_name}
                value={form.address_name}
                onChange={(e) => {
                  clearFieldError('address_name')
                  setForm((f) => ({ ...f, address_name: e.target.value }))
                }}
                disabled={saving}
              />
              <Input
                id="addr-company"
                label="Company (Optional)"
                placeholder="Optional"
                maxLength={100}
                error={fieldErrors.company}
                value={form.company}
                onChange={(e) => {
                  clearFieldError('company')
                  setForm((f) => ({ ...f, company: e.target.value }))
                }}
                disabled={saving}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                id="addr-first-name"
                label="First Name *"
                required
                autoComplete="given-name"
                maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.first_name}
                error={fieldErrors.first_name}
                value={form.first_name}
                onChange={(e) => {
                  clearFieldError('first_name')
                  setForm((f) => ({ ...f, first_name: e.target.value }))
                }}
                disabled={saving}
              />
              <Input
                id="addr-last-name"
                label="Last Name *"
                required
                autoComplete="family-name"
                maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.last_name}
                error={fieldErrors.last_name}
                value={form.last_name}
                onChange={(e) => {
                  clearFieldError('last_name')
                  setForm((f) => ({ ...f, last_name: e.target.value }))
                }}
                disabled={saving}
              />
            </div>

            <Input
              id="addr-line1"
              label="Street Address *"
              required
              autoComplete="address-line1"
              maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.address_1}
              placeholder="725 Fifth Avenue"
              error={fieldErrors.address_1}
              value={form.address_1}
              onChange={(e) => {
                clearFieldError('address_1')
                setForm((f) => ({ ...f, address_1: e.target.value }))
              }}
              disabled={saving}
            />

            <Input
              id="addr-line2"
              label="Apartment, Suite, Unit (Optional)"
              autoComplete="address-line2"
              maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.address_2}
              placeholder="Suite 1400"
              error={fieldErrors.address_2}
              value={form.address_2}
              onChange={(e) => {
                clearFieldError('address_2')
                setForm((f) => ({ ...f, address_2: e.target.value }))
              }}
              disabled={saving}
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Input
                id="addr-city"
                label="City *"
                required
                autoComplete="address-level2"
                maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.city}
                error={fieldErrors.city}
                value={form.city}
                onChange={(e) => {
                  clearFieldError('city')
                  setForm((f) => ({ ...f, city: e.target.value }))
                }}
                disabled={saving}
              />
              {regions ? (
                <Select
                  id="addr-province"
                  label={provinceLabel}
                  required
                  autoComplete="address-level1"
                  error={fieldErrors.province}
                  value={form.province}
                  onChange={(e) => {
                    clearFieldError('province')
                    setForm((f) => ({ ...f, province: e.target.value }))
                  }}
                  disabled={saving}
                >
                  <option value="">{us ? 'Select state' : 'Select province'}</option>
                  {form.province && !Object.hasOwn(regions, form.province) ? (
                    <option value={form.province}>{form.province}</option>
                  ) : null}
                  {Object.entries(regions).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  id="addr-province"
                  label={provinceLabel}
                  autoComplete="address-level1"
                  maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.province}
                  error={fieldErrors.province}
                  value={form.province}
                  onChange={(e) => {
                    clearFieldError('province')
                    setForm((f) => ({ ...f, province: e.target.value }))
                  }}
                  disabled={saving}
                />
              )}
              <Input
                id="addr-postal"
                label={postalLabel}
                required={us || ca}
                autoComplete="postal-code"
                maxLength={PAYMENT_ADDRESS_MAX_LENGTHS.postal_code}
                placeholder={us ? '10022' : ca ? 'M5V 3L9' : ''}
                error={fieldErrors.postal_code}
                value={form.postal_code}
                onChange={(e) => {
                  clearFieldError('postal_code')
                  setForm((f) => ({ ...f, postal_code: e.target.value }))
                }}
                disabled={saving}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <Select
                id="addr-country"
                label="Country / Territory *"
                required
                error={fieldErrors.country_code}
                value={form.country_code}
                onChange={(e) => {
                  const nextCode = e.target.value.toUpperCase()
                  clearFieldError('country_code', 'province', 'postal_code', 'phone')
                  setForm((f) => ({ ...f, country_code: nextCode, province: '' }))
                }}
                disabled={saving}
              >
                <optgroup label="Core Markets">
                  {PRIMARY_COUNTRIES.map((country) => (
                    <option key={country.code} value={country.code}>
                      {country.name} ({country.code})
                    </option>
                  ))}
                </optgroup>
                <optgroup label="All Countries & Territories">
                  {OTHER_COUNTRIES.map((country) => (
                    <option key={country.code} value={country.code}>
                      {country.name} ({country.code})
                    </option>
                  ))}
                </optgroup>
              </Select>

              <PhoneNumberInput
                id="addr-phone"
                label="Phone Number *"
                value={form.phone}
                countryCode={form.country_code}
                required
                maxLength={PAYMENT_CONTACT_LIMITS.phone}
                autoComplete="tel"
                error={fieldErrors.phone}
                disabled={saving}
                onChange={(nextPhone) => {
                  clearFieldError('phone')
                  setForm((f) => ({ ...f, phone: nextPhone }))
                }}
              />
            </div>

            <div className="flex flex-wrap gap-5 pt-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0D0D0D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.is_default_shipping}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      is_default_shipping: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded border-[#D4D4D4] accent-[#0D0D0D]"
                />
                Set as Default Shipping
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0D0D0D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.is_default_billing}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      is_default_billing: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded border-[#D4D4D4] accent-[#0D0D0D]"
                />
                Set as Default Billing
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={saving}
                className="bg-[#0D0D0D] hover:bg-[#262626]"
              >
                {saving
                  ? 'Saving…'
                  : editingId
                    ? 'Save Changes'
                    : 'Save Address'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={closeForm}
                disabled={saving}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {/* Saved Addresses Grid */}
      {loading && addresses.length === 0 ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
          <p className="text-xs text-[#595959]">Loading saved addresses…</p>
        </Card>
      ) : addresses.length === 0 ? (
        <Card padding="lg" className="text-center space-y-4">
          <h2 className="font-serif-luxury text-2xl font-semibold text-[#0D0D0D]">
            No Saved Addresses Yet
          </h2>
          <p className="text-sm text-[#595959] max-w-md mx-auto">
            Add your preferred insured shipping or billing address to streamline future fine jewelry orders.
          </p>
          {!formOpen ? (
            <Button
              variant="primary"
              size="sm"
              onClick={openCreateForm}
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              + Add Your First Address
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {addresses.map((addr) => {
            const fullName = [addr.first_name, addr.last_name]
              .filter(Boolean)
              .join(' ')
            const countryName = addr.country_code
              ? findCountryByCode(addr.country_code)?.name || addr.country_code
              : ''
            const cityLine = [addr.city, addr.province, addr.postal_code]
              .filter(Boolean)
              .join(', ')
            const isBusy = busyAddressId === addr.id
            const isConfirmingDelete = confirmDeleteId === addr.id

            return (
              <Card
                key={addr.id}
                padding="md"
                className="flex flex-col justify-between gap-4"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-[#0D0D0D]">
                      {addr.address_name || fullName || 'Saved Address'}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {addr.is_default_shipping ? (
                        <Badge variant="dark">Default Shipping</Badge>
                      ) : null}
                      {addr.is_default_billing ? (
                        <Badge variant="neutral">Default Billing</Badge>
                      ) : null}
                    </div>
                  </div>

                  <div className="text-xs sm:text-sm text-[#595959] space-y-0.5 leading-relaxed">
                    {addr.address_name && fullName ? (
                      <p className="font-medium text-[#0D0D0D]">{fullName}</p>
                    ) : null}
                    {addr.company ? <p>{addr.company}</p> : null}
                    {addr.address_1 ? <p>{addr.address_1}</p> : null}
                    {addr.address_2 ? <p>{addr.address_2}</p> : null}
                    {cityLine ? <p>{cityLine}</p> : null}
                    {countryName ? <p>{countryName}</p> : null}
                    {addr.phone ? (
                      <p className="pt-1 text-xs text-[#737373] tabular-nums">
                        {addr.phone}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="pt-3 border-t border-[#E5E5E5] space-y-2.5">
                  {!addr.is_default_shipping || !addr.is_default_billing ? (
                    <div className="flex flex-wrap gap-3 text-[11px]">
                      {!addr.is_default_shipping ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleSetDefault(addr.id, 'is_default_shipping')
                          }
                          className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
                        >
                          Set default shipping
                        </button>
                      ) : null}
                      {!addr.is_default_billing ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleSetDefault(addr.id, 'is_default_billing')
                          }
                          className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
                        >
                          Set default billing
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => openEditForm(addr)}
                    >
                      Edit
                    </Button>

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          size="sm"
                          loading={isBusy}
                          onClick={() => void handleDelete(addr.id)}
                        >
                          Confirm Delete
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(addr.id)}
                        className="text-[#B91C1C] hover:text-[#991B1B] hover:bg-[#FEF2F2]"
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function AccountAddressesClient() {
  return (
    <AccountShell activeTab="addresses" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <AddressesContent ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}
