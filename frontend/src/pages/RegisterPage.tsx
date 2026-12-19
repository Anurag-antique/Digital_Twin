import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Crosshair,
  MapPin,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import { LocationPickerMap } from '../components/LocationPickerMap.tsx';
import {
  INDIAN_STATES_AND_UTS,
  normalizeIndianPhone,
  validateIndianPinCode,
} from '../../../shared/india.ts';

interface GeocodeCandidate {
  displayName: string;
  latitude: number;
  longitude: number;
  isApproximate: boolean;
  precisionLabel: 'exact_facility' | 'street_level' | 'locality_or_centroid';
  state?: string;
  postcode?: string;
}

interface GeocodeResponse {
  providerConfigured: boolean;
  provider: string;
  usedFallbackAddressOnly: boolean;
  candidates: GeocodeCandidate[];
  message?: string;
}

export function RegisterPage() {
  const { officialOrganization, setEnvironmentMode } = useAuth();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    orgName: '',
    orgType: 'hospital' as 'hospital' | 'blood_bank',
    registrationIdentifier: '',
    state: '',
    city: '',
    address: '',
    pinCode: '',
    representativeName: '',
    contactPhone: '',
    email: '',
    password: '',
  });

  // Location selection & confirmation state
  const [selectedLat, setSelectedLat] = useState<number | null>(null);
  const [selectedLng, setSelectedLng] = useState<number | null>(null);
  const [locationMethod, setLocationMethod] = useState<'geocoded' | 'manual_pin' | 'browser_geolocation' | null>(null);
  const [locationAccuracyM, setLocationAccuracyM] = useState<number | null>(null);
  const [isApproximateLocation, setIsApproximateLocation] = useState(false);
  const [geocodedState, setGeocodedState] = useState<string | undefined>(undefined);
  const [geocodedPinCode, setGeocodedPinCode] = useState<string | undefined>(undefined);
  const [locationConfirmed, setLocationConfirmed] = useState(false);

  // Geocoding UI state
  const [geocodingBusy, setGeocodingBusy] = useState(false);
  const [geocodeCandidates, setGeocodeCandidates] = useState<GeocodeCandidate[]>([]);
  const [geocodeNotice, setGeocodeNotice] = useState<string | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);

  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [verificationMode, setVerificationMode] = useState<'automatic' | 'administrative' | 'unavailable'>('automatic');
  const [regSuccess, setRegSuccess] = useState<{
    organizationId: number;
    verificationStatus: string;
    verificationMode?: string;
    locationVerificationStatus?: string;
    locationReviewFlag?: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    setEnvironmentMode('official');
    apiRequest<{ verificationMode?: 'automatic' | 'administrative' | 'unavailable' }>('/api/public/auth-config', {
      env: 'official',
    })
      .then((res) => {
        if (res.verificationMode) setVerificationMode(res.verificationMode);
      })
      .catch(() => {});
  }, [setEnvironmentMode]);

  useEffect(() => {
    if (officialOrganization) {
      navigate('/dashboard');
    }
  }, [officialOrganization, navigate]);

  const handleAddressChange = (field: 'state' | 'city' | 'address' | 'pinCode', value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    // Reset confirmation whenever address changes
    setLocationConfirmed(false);
  };

  const applySelectedCoordinates = (
    lat: number,
    lng: number,
    method: 'geocoded' | 'manual_pin' | 'browser_geolocation',
    opts?: {
      approximate?: boolean;
      accuracyM?: number | null;
      state?: string;
      postcode?: string;
    }
  ) => {
    setSelectedLat(lat);
    setSelectedLng(lng);
    setLocationMethod(method);
    setIsApproximateLocation(Boolean(opts?.approximate));
    setLocationAccuracyM(opts?.accuracyM ?? null);
    setGeocodedState(opts?.state);
    setGeocodedPinCode(opts?.postcode);
    // Reset confirmation whenever marker moves
    setLocationConfirmed(false);
  };

  const handleLocateOnMap = async () => {
    setError('');
    setGeocodeNotice(null);
    setGeocodeCandidates([]);

    if (!form.state || !form.city.trim() || !form.address.trim() || !form.pinCode.trim()) {
      setError('Please enter State / UT, City / Town / Village, Street Address, and PIN Code before locating on map.');
      return;
    }
    if (!validateIndianPinCode(form.pinCode)) {
      setError('Please enter a valid 6-digit Indian PIN code.');
      return;
    }

    setGeocodingBusy(true);
    try {
      const res = await apiRequest<GeocodeResponse>('/api/public/geocode', {
        env: 'official',
        method: 'POST',
        body: JSON.stringify({
          orgName: form.orgName.trim() || undefined,
          streetAddress: form.address.trim(),
          city: form.city.trim(),
          state: form.state,
          pinCode: form.pinCode.trim(),
        }),
      });

      if (!res.providerConfigured) {
        setGeocodeNotice(
          res.message ||
            'Automated geocoding is not enabled on this server. Click directly on the map to place the facility pin or use "Use Current Location".'
        );
        return;
      }

      if (res.candidates.length === 0) {
        setGeocodeNotice(
          res.message ||
            'No matching location was found. Please zoom into the map and place the facility marker manually.'
        );
        return;
      }

      setGeocodeCandidates(res.candidates);
      const first = res.candidates[0];
      applySelectedCoordinates(first.latitude, first.longitude, 'geocoded', {
        approximate: first.isApproximate,
        state: first.state,
        postcode: first.postcode,
      });

      if (first.isApproximate) {
        setGeocodeNotice(
          'Only an approximate locality or PIN centroid was detected. Please drag the pin on the map to the exact facility entrance before confirming.'
        );
      } else if (res.usedFallbackAddressOnly) {
        setGeocodeNotice(
          'Facility name was not listed in map data; located using the street address. Please verify and adjust the marker if needed.'
        );
      } else if (res.candidates.length > 1) {
        setGeocodeNotice('Multiple matching locations found. Select the correct match below or drag the pin on the map.');
      }
    } catch (err) {
      setGeocodeNotice((err as Error).message || 'Geocoding failed. Please place the pin manually on the map.');
    } finally {
      setGeocodingBusy(false);
    }
  };

  const handleUseCurrentLocation = () => {
    setError('');
    setGeocodeNotice(null);

    if (!('geolocation' in navigator)) {
      setError('Geolocation is not supported by this browser. Please place the pin manually on the map.');
      return;
    }

    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGpsBusy(false);
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        const accuracy = Number.isFinite(position.coords.accuracy) ? Math.round(position.coords.accuracy) : null;

        applySelectedCoordinates(lat, lng, 'browser_geolocation', {
          approximate: accuracy !== null && accuracy > 250,
          accuracyM: accuracy,
        });

        if (accuracy !== null && accuracy > 250) {
          setGeocodeNotice(
            `Device location acquired with ~${accuracy}m accuracy. Please zoom in and drag the marker to the exact facility building if needed.`
          );
        }
      },
      (geoErr) => {
        setGpsBusy(false);
        switch (geoErr.code) {
          case geoErr.PERMISSION_DENIED:
            setError('Location permission was denied. Please place the facility pin manually on the map.');
            break;
          case geoErr.POSITION_UNAVAILABLE:
            setError('Device location is currently unavailable. Please place the facility pin manually on the map.');
            break;
          case geoErr.TIMEOUT:
            setError('Location request timed out. Please try again or place the pin manually on the map.');
            break;
          default:
            setError('Unable to retrieve current location. Please place the pin manually on the map.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const validateForm = (): string | null => {
    if (
      !form.orgName.trim() ||
      !form.registrationIdentifier.trim() ||
      !form.state ||
      !form.city.trim() ||
      !form.address.trim() ||
      !form.pinCode.trim() ||
      !form.representativeName.trim() ||
      !form.contactPhone.trim()
    ) {
      return 'Please complete all required organization, address, and representative fields.';
    }

    if (!validateIndianPinCode(form.pinCode)) {
      return 'Please enter a valid 6-digit Indian PIN code.';
    }

    if (!normalizeIndianPhone(form.contactPhone)) {
      return 'Please enter a valid Indian mobile or landline phone number (+91).';
    }

    if (selectedLat === null || selectedLng === null) {
      return 'Please locate and mark the healthcare facility on the map.';
    }

    if (!locationConfirmed) {
      return 'Please confirm that the marked location represents the actual healthcare facility.';
    }

    if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return 'Please enter a valid official email address.';
    }
    if (form.password.length < 8) {
      return 'Password must be at least 8 characters long.';
    }

    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setRegSuccess(null);

    const validationError = validateForm();
    if (validationError) {
      setError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        organizationId: number;
        verificationStatus: string;
        locationVerificationStatus?: string;
        locationReviewFlag?: boolean;
        message: string;
      }>('/api/auth/register', {
        env: 'official',
        method: 'POST',
        body: JSON.stringify({
          orgName: form.orgName.trim(),
          orgType: form.orgType,
          registrationIdentifier: form.registrationIdentifier.trim(),
          state: form.state,
          city: form.city.trim(),
          address: form.address.trim(),
          pinCode: form.pinCode.trim(),
          latitude: selectedLat,
          longitude: selectedLng,
          locationMethod: locationMethod || 'manual_pin',
          locationConfirmed,
          locationAccuracyM: locationAccuracyM,
          geocodedState,
          geocodedPinCode,
          representativeName: form.representativeName.trim(),
          contactPhone: form.contactPhone.trim(),
          email: form.email.trim(),
          password: form.password,
        }),
      });
      setRegSuccess(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Home</span>
          </Link>
          <span className="hidden font-display text-sm font-semibold text-slate-900 sm:inline">
            Healthcare Supply Chain Digital Twin
          </span>
          <Link
            to="/login"
            className="text-sm font-medium text-teal-700 transition-colors hover:text-teal-800"
          >
            Organization Sign In
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-10">
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="border-b border-slate-100 pb-5">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-teal-700">
              <ShieldCheck className="h-4 w-4" />
              <span>India Healthcare Facility Onboarding</span>
            </div>
            <h1 className="mt-2 font-display text-2xl font-bold text-slate-900">
              Register Healthcare Organization
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {verificationMode === 'automatic'
                ? 'Submit your hospital or blood bank details to join the coordinated supply network. Facilities registered in this environment are automatically verified for immediate sign-in.'
                : 'Submit your hospital or blood bank details to join the coordinated supply network. All new registrations undergo independent administrative verification before activation.'}
            </p>
          </div>

          {error && (
            <div
              className="mt-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              role="alert"
            >
              {error}
            </div>
          )}

          {regSuccess ? (
            <div
              className={`mt-6 rounded-lg border p-5 ${
                regSuccess.verificationStatus === 'verified'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2.5 text-base font-semibold">
                <CheckCircle2
                  className={`h-5 w-5 shrink-0 ${
                    regSuccess.verificationStatus === 'verified' ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                />
                <span>
                  {regSuccess.verificationStatus === 'verified'
                    ? 'Registration Complete — Ready to Sign In'
                    : 'Registration Pending Verification'}
                </span>
              </div>
              <p
                className={`mt-2 text-sm leading-relaxed ${
                  regSuccess.verificationStatus === 'verified' ? 'text-emerald-900' : 'text-amber-800'
                }`}
              >
                {regSuccess.message}
              </p>
              <div
                className={`mt-4 flex flex-wrap items-center gap-4 border-t pt-3 text-xs font-medium ${
                  regSuccess.verificationStatus === 'verified'
                    ? 'border-emerald-200/80 text-emerald-900'
                    : 'border-amber-200/70 text-amber-900'
                }`}
              >
                <span>Reference ID: #{regSuccess.organizationId}</span>
                <span>
                  Organization Status:{' '}
                  {regSuccess.verificationStatus === 'verified' ? 'Verified & Active' : 'Pending Verification'}
                </span>
                <span>
                  Location Status:{' '}
                  {regSuccess.locationReviewFlag
                    ? 'Flagged for Administrative Location Review'
                    : 'Applicant Confirmed (Pending Admin Verification)'}
                </span>
              </div>
              <div className="mt-5 flex gap-3">
                <Link
                  to="/login"
                  className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
                >
                  Go to Organization Sign In
                </Link>
                <Link
                  to="/"
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Return Home
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-8">
              {/* Section 1: Organization Details */}
              <section aria-labelledby="sec-org" className="space-y-4">
                <h2 id="sec-org" className="border-b border-slate-100 pb-2 text-sm font-semibold text-slate-900">
                  1. Organization Details
                </h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label htmlFor="reg-org-name" className="block text-xs font-medium text-slate-700">
                      Organization Name
                    </label>
                    <input
                      id="reg-org-name"
                      type="text"
                      required
                      value={form.orgName}
                      onChange={(e) => setForm({ ...form, orgName: e.target.value })}
                      placeholder="Official registered name of the hospital or blood bank"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-org-type" className="block text-xs font-medium text-slate-700">
                      Facility Type
                    </label>
                    <select
                      id="reg-org-type"
                      value={form.orgType}
                      onChange={(e) => setForm({ ...form, orgType: e.target.value as 'hospital' | 'blood_bank' })}
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    >
                      <option value="hospital">Hospital</option>
                      <option value="blood_bank">Blood Bank</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="reg-identifier" className="block text-xs font-medium text-slate-700">
                      Registration / License Identifier
                    </label>
                    <input
                      id="reg-identifier"
                      type="text"
                      required
                      value={form.registrationIdentifier}
                      onChange={(e) => setForm({ ...form, registrationIdentifier: e.target.value })}
                      placeholder="State Clinical Establishment or Blood Bank License ID"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              </section>

              {/* Section 3: Facility Address */}
              <section aria-labelledby="sec-address" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <h2 id="sec-address" className="text-sm font-semibold text-slate-900">
                    2. Facility Address
                  </h2>
                  <span className="text-xs text-slate-500">Country: India</span>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="reg-state" className="block text-xs font-medium text-slate-700">
                      State / Union Territory
                    </label>
                    <select
                      id="reg-state"
                      required
                      value={form.state}
                      onChange={(e) => handleAddressChange('state', e.target.value)}
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    >
                      <option value="">Select State / Union Territory</option>
                      {INDIAN_STATES_AND_UTS.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="reg-city" className="block text-xs font-medium text-slate-700">
                      City / Town / Village
                    </label>
                    <input
                      id="reg-city"
                      type="text"
                      required
                      value={form.city}
                      onChange={(e) => handleAddressChange('city', e.target.value)}
                      placeholder="City, town, or village name"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="reg-address" className="block text-xs font-medium text-slate-700">
                      Street Address
                    </label>
                    <input
                      id="reg-address"
                      type="text"
                      required
                      value={form.address}
                      onChange={(e) => handleAddressChange('address', e.target.value)}
                      placeholder="Building, road, locality, and nearby landmarks"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-pincode" className="block text-xs font-medium text-slate-700">
                      PIN Code
                    </label>
                    <input
                      id="reg-pincode"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={form.pinCode}
                      onChange={(e) => handleAddressChange('pinCode', e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6-digit Indian PIN code"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={handleLocateOnMap}
                      disabled={geocodingBusy}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-teal-700 bg-teal-50 px-4 py-2 text-sm font-medium text-teal-800 transition-colors hover:bg-teal-100 disabled:opacity-60"
                    >
                      <Search className="h-4 w-4" />
                      <span>{geocodingBusy ? 'Locating Facility...' : 'Locate Facility on Map'}</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Section 4: Location Confirmation */}
              <section aria-labelledby="sec-location" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <div>
                    <h2 id="sec-location" className="text-sm font-semibold text-slate-900">
                      3. Location Confirmation
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Locate via address, click/drag the pin directly on the map, or use your current device location if you are physically at the facility.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleUseCurrentLocation}
                    disabled={gpsBusy}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    <Crosshair className="h-3.5 w-3.5 text-teal-700" />
                    <span>{gpsBusy ? 'Detecting Location...' : 'Use Current Location'}</span>
                  </button>
                </div>

                <p className="text-[11px] text-slate-500">
                  Use &quot;Use Current Location&quot; only when you are physically present at the healthcare facility.
                </p>

                {geocodeNotice && (
                  <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <span>{geocodeNotice}</span>
                  </div>
                )}

                {geocodeCandidates.length > 1 && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                    <div className="text-xs font-medium text-slate-700">Select matching location:</div>
                    <div className="mt-2 space-y-1.5">
                      {geocodeCandidates.map((cand, idx) => {
                        const isSelected =
                          selectedLat === cand.latitude && selectedLng === cand.longitude;
                        return (
                          <button
                            key={`${cand.latitude}-${cand.longitude}-${idx}`}
                            type="button"
                            onClick={() =>
                              applySelectedCoordinates(cand.latitude, cand.longitude, 'geocoded', {
                                approximate: cand.isApproximate,
                                state: cand.state,
                                postcode: cand.postcode,
                              })
                            }
                            className={`flex w-full items-center justify-between rounded border px-3 py-2 text-left text-xs ${
                              isSelected
                                ? 'border-teal-600 bg-teal-50 text-teal-900'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <span className="truncate pr-2">{cand.displayName}</span>
                            <span className="shrink-0 font-mono text-[11px] text-slate-500">
                              {cand.isApproximate ? 'Approximate' : 'Matched'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <LocationPickerMap
                  latitude={selectedLat}
                  longitude={selectedLng}
                  isApproximate={isApproximateLocation}
                  onSelectLocation={(lat, lng, method) => {
                    setGeocodeNotice(null);
                    applySelectedCoordinates(lat, lng, method);
                  }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-2 text-slate-700">
                    <MapPin className="h-4 w-4 text-teal-700" />
                    {selectedLat !== null && selectedLng !== null ? (
                      <span className="font-mono">
                        {selectedLat.toFixed(6)}, {selectedLng.toFixed(6)}
                        {locationAccuracyM !== null ? ` (±${locationAccuracyM}m)` : ''}
                      </span>
                    ) : (
                      <span>No facility pin placed yet. Click on the map or use Locate Facility on Map.</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {locationMethod && (
                      <span className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 border border-slate-200">
                        {locationMethod === 'geocoded'
                          ? isApproximateLocation
                            ? 'Detected (Approximate)'
                            : 'Detected via Address'
                          : locationMethod === 'browser_geolocation'
                          ? 'Device GPS'
                          : 'Manual Pin'}
                      </span>
                    )}
                    {locationConfirmed && (
                      <span className="rounded bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 border border-teal-200">
                        Applicant Confirmed (Pending Admin Verification)
                      </span>
                    )}
                  </div>
                </div>

                <label className="flex items-start gap-2.5 rounded-md border border-slate-200 bg-white p-3 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={locationConfirmed}
                    disabled={selectedLat === null || selectedLng === null}
                    onChange={(e) => setLocationConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    I confirm that the marked location represents the actual healthcare facility.
                  </span>
                </label>
              </section>

              {/* Section 4: Authorized Representative Details */}
              <section aria-labelledby="sec-rep" className="space-y-4">
                <h2 id="sec-rep" className="border-b border-slate-100 pb-2 text-sm font-semibold text-slate-900">
                  4. Authorized Representative Details
                </h2>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="reg-rep-name" className="block text-xs font-medium text-slate-700">
                      Authorized Representative Name
                    </label>
                    <input
                      id="reg-rep-name"
                      type="text"
                      required
                      value={form.representativeName}
                      onChange={(e) => setForm({ ...form, representativeName: e.target.value })}
                      placeholder="Full name of authorized representative"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-phone" className="block text-xs font-medium text-slate-700">
                      Official Contact Phone (India +91)
                    </label>
                    <div className="mt-1 flex rounded-md border border-slate-300 focus-within:border-teal-600">
                      <span className="inline-flex items-center border-r border-slate-300 bg-slate-50 px-3 text-xs font-mono font-medium text-slate-600">
                        +91
                      </span>
                      <input
                        id="reg-phone"
                        type="tel"
                        required
                        value={form.contactPhone}
                        onChange={(e) => setForm({ ...form, contactPhone: e.target.value })}
                        placeholder="10-digit mobile or STD + landline"
                        className="w-full rounded-r-md px-3 py-2 text-sm focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700">
                      Official Login Email
                    </label>
                    <input
                      id="reg-email"
                      type="email"
                      required
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      placeholder="representative@facility.org"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700">
                      Password (minimum 8 characters)
                    </label>
                    <input
                      id="reg-password"
                      type="password"
                      required
                      minLength={8}
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      placeholder="Create a strong password"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              </section>

              {/* Section 5: Registration Submission */}
              <section aria-labelledby="sec-submit" className="border-t border-slate-100 pt-5">
                <h2 id="sec-submit" className="sr-only">
                  5. Registration Submission
                </h2>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-md bg-teal-700 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                >
                  {submitting ? 'Submitting Registration...' : 'Submit Organization Registration'}
                </button>
                <p className="mt-3 text-center text-xs text-slate-500">
                  {verificationMode === 'automatic'
                    ? 'Automatic verification is active in this environment. Your organization will be verified immediately upon registration.'
                    : verificationMode === 'unavailable'
                    ? 'Registration is currently unavailable because administrative verification is not configured.'
                    : 'Newly registered facilities remain in pending verification status until approved by a network administrator.'}
                </p>
              </section>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
