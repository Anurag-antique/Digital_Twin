import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Building2, Lock, ShieldCheck, Truck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export function LandingPage() {
  const { officialOrganization } = useAuth();
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [transportImgFailed, setTransportImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-center px-3 py-3.5 sm:justify-between sm:gap-4 sm:px-6 sm:py-4 lg:gap-8">
          <Link
            to="/"
            className="font-display text-[13px] min-[375px]:text-[15px] min-[425px]:text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 sm:text-base lg:text-lg"
          >
            Healthcare Supply Chain <span className="text-teal-700 sm:text-slate-900">Digital Twin</span>
          </Link>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <a href="#challenges" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Challenges
            </a>
            <a href="#methodology" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Methodology
            </a>
            <a href="#benefits" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Benefits
            </a>
            <a href="#security" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Privacy &amp; Security
            </a>
          </nav>

          <div className="hidden items-center gap-3 shrink-0 sm:flex">
            <Link
              to="/demo"
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Explore Demo
            </Link>
            <Link
              to={officialOrganization ? '/dashboard' : '/login'}
              className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              {officialOrganization ? 'Open Portal' : 'Organization Sign In'}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="border-b border-slate-200 bg-slate-50">
        <div className="mx-auto grid max-w-7xl grid-cols-1 items-stretch gap-10 px-6 py-14 lg:grid-cols-12 lg:py-20">
          <div className="flex flex-col justify-center lg:col-span-6">
            <p className="text-xs font-medium tracking-wide text-teal-700">
              Unified Control Tower · Hospitals &amp; Blood Banks
            </p>
            <h1 className="mt-3 font-display text-3xl font-bold leading-tight tracking-tight text-slate-900 sm:text-4xl lg:text-5xl">
              Coordinated Medical Inventory and Cold-Chain Redistribution
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600">
              Enable independent hospitals and blood banks to track batch-level stock, prevent critical shortages, rescue near-expiry supplies, and coordinate dual-approved transfers through an event-driven Digital Twin without exposing private hospital records.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                to={officialOrganization ? '/dashboard' : '/login'}
                className="inline-flex items-center gap-2 rounded-md bg-teal-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                <span>Organization Sign In</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/register"
                className="rounded-md border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Register Organization
              </Link>
              <Link
                to="/demo"
                className="rounded-md border border-amber-300 bg-amber-50 px-5 py-2.5 text-sm font-medium text-amber-900 transition-colors hover:bg-amber-100 whitespace-nowrap shrink-0"
              >
                Explore Demo
              </Link>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <span>Zero Patient PII</span>
              <span aria-hidden="true">·</span>
              <span>Equal Organization Privileges</span>
              <span aria-hidden="true">·</span>
              <span>Consent-Gated Local Forecasting</span>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="h-full min-h-[280px] overflow-hidden rounded-lg border border-slate-200 bg-white">
              {!heroImgFailed ? (
                <img
                  src="/src/assets/images/hero_medical_logistics_1797510497933.jpg"
                  alt="Modern hospital cold-chain pharmacy and medical supply storage facility"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full min-h-[280px] flex-col items-center justify-center bg-slate-100 p-8 text-center">
                  <Building2 className="h-10 w-10 text-teal-700" />
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    Hospital &amp; Blood Bank Cold-Chain Control Tower
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Healthcare Supply Chain Challenges */}
      <section id="challenges" className="border-b border-slate-200 bg-white py-16">
        <div className="mx-auto max-w-7xl px-6">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-bold text-slate-900 sm:text-3xl">
              Healthcare Supply Chain Challenges Addressed
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Independent clinical facilities face simultaneous stock-outs of life-saving blood components and critical medicines while nearby institutions hold unutilized surplus nearing expiration.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <h3 className="text-base font-semibold text-slate-900">
                01. Fragmented Visibility &amp; Sudden Shortages
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Hospitals lack a shared, privacy-preserving view of regional surplus for O-negative blood units, platelets, and critical ICU medications during trauma surges.
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <h3 className="text-base font-semibold text-slate-900">
                02. Expiry Wastage &amp; Unchecked Dumping
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Ad-hoc transfers risk shifting near-expiry financial losses onto receiving hospitals unless shelf life and expected daily consumption are validated upfront.
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <h3 className="text-base font-semibold text-slate-900">
                03. Cold-Chain Excursion Risk
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Biologics, plasma, and blood units require strict 2–8°C, 20–24°C agitated, or ultra-cold logistics with documented chain-of-custody before clinical intake.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Digital Twin Working Methodology */}
      <section id="methodology" className="border-b border-slate-200 bg-slate-50 py-16">
        <div className="mx-auto max-w-7xl px-6">
          <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <div className="h-full min-h-[260px] overflow-hidden rounded-lg border border-slate-200 bg-white">
                {!transportImgFailed ? (
                  <img
                    src="/src/assets/images/cold_chain_transport_1797510499649.jpg"
                    alt="Clinical cold-chain courier loading temperature-monitored container outside hospital"
                    referrerPolicy="no-referrer"
                    onError={() => setTransportImgFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full min-h-[260px] flex-col items-center justify-center bg-slate-100 p-8 text-center">
                    <Truck className="h-10 w-10 text-teal-700" />
                    <p className="mt-3 text-sm font-semibold text-slate-800">
                      Monitored Cold-Chain Dispatch
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col justify-center lg:col-span-7">
              <h2 className="font-display text-2xl font-bold text-slate-900 sm:text-3xl">
                Digital Twin Working Methodology
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Every inventory update, surplus declaration, reservation, approval, and dispatch emits an idempotent event to synchronize the virtual supply network in real time.
              </p>

              <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-md border border-slate-200 bg-white p-4">
                  <div className="text-xs font-semibold text-teal-700">Step 01</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    Manual &amp; CSV/Excel Batch Control
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Track total, reserved, available, and minimum safety stock. Declare transferable surplus explicitly.
                  </p>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-4">
                  <div className="text-xs font-semibold text-teal-700">Step 02</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    Consent-Gated Demand Forecasting
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    When enabled, 24h–72h forecasts run strictly on your hospital&apos;s own historical usage records.
                  </p>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-4">
                  <div className="text-xs font-semibold text-teal-700">Step 03</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    Explainable Matching &amp; Procurement
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Compare fresh quotations against multi-supplier redistribution with Consumption-Before-Expiry checks.
                  </p>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-4">
                  <div className="text-xs font-semibold text-teal-700">Step 04</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    Dual-Approved Cold-Chain Dispatch
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Require supplier and receiver approvals, reserve stock atomically, and monitor simulated transit telemetry.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Benefits & Privacy/Security */}
      <section id="benefits" className="border-b border-slate-200 bg-white py-16">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-6 lg:grid-cols-2">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900">
              Benefits of Shortage Prevention &amp; Redistribution
            </h2>
            <ul className="mt-5 space-y-3 text-sm text-slate-600">
              <li className="border-b border-slate-100 pb-3">
                <strong className="text-slate-900">Safety Stock Protection:</strong> Matching and reservation constraints strictly block any allocation that would dip into a supplier&apos;s minimum safety buffer.
              </li>
              <li className="border-b border-slate-100 pb-3">
                <strong className="text-slate-900">Consumption-Before-Expiry Validation:</strong> Prevents transferring near-expiry medicine unless the receiving hospital&apos;s daily usage confirms timely clinical consumption.
              </li>
              <li className="pb-1">
                <strong className="text-slate-900">Clinical Blood Product Stewardship:</strong> Blood components follow dedicated medical transfer workflows and cost-recovery rules rather than commercial merchandise discounting.
              </li>
            </ul>
          </div>

          <div id="security" className="rounded-lg border border-slate-200 bg-slate-50 p-6">
            <div className="flex items-center gap-2 text-teal-700">
              <ShieldCheck className="h-5 w-5" />
              <h2 className="font-display text-xl font-bold text-slate-900">
                Privacy &amp; Security Architecture
              </h2>
            </div>
            <div className="mt-4 space-y-3 text-sm text-slate-600">
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                <span>
                  <strong className="text-slate-900">Equal Peer Workspaces:</strong> No privileged web admin hierarchy. Every hospital and blood bank operates in an isolated workspace enforced on the server.
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                <span>
                  <strong className="text-slate-900">3-Tier Selective Sharing:</strong> Keep data private, authorize internal matching only, or share surplus/requests with verified peers. Full inventory and consumption logs are never exposed.
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                <span>
                  <strong className="text-slate-900">Zero Patient Information:</strong> The platform stores only aggregate medical resource quantities, batch numbers, and logistics telemetry—never patient records or PII.
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="bg-white py-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 text-xs text-slate-500">
          <div>Healthcare Supply Chain Digital Twin · Open-Source Clinical Logistics Demonstration</div>
          <div className="flex items-center gap-4">
            <Link to="/login" className="hover:text-slate-900">
              Organization Sign In
            </Link>
            <Link to="/register" className="hover:text-slate-900">
              Register Organization
            </Link>
            <Link to="/demo" className="hover:text-slate-900">
              Explore Demo
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
