import { DbInstance } from '../db/schema.ts';
import { MatchingEngine } from './matchingEngine.ts';

export interface ProcurementEvaluationInput {
  requestId: number;
  organizationId: number;
  freshUnitCost?: number;
  freshTransportCost?: number;
  freshDeliveryHours?: number;
  freshShelfLifeDays?: number;
  expectedDailyConsumptionOverride?: number;
  quoteSourceLabel?: string;
}

export class ProcurementEngine {
  constructor(private db: DbInstance, private matchingEngine: MatchingEngine) {}

  public evaluateRequest(input: ProcurementEvaluationInput) {
    const req = this.db
      .prepare(`
        SELECT rq.*, r.name as resource_name, r.unit, r.is_blood_product, r.default_unit_cost, r.standard_shelf_life_days
        FROM resource_requests rq
        JOIN resource_catalog r ON r.id = rq.resource_id
        WHERE rq.id = ? AND rq.organization_id = ?
      `)
      .get(input.requestId, input.organizationId) as
      | {
          id: number;
          organization_id: number;
          resource_id: number;
          required_quantity: number;
          fulfilled_quantity: number;
          urgency: string;
          min_remaining_shelf_life_days: number;
          expected_daily_consumption: number;
          resource_name: string;
          unit: string;
          is_blood_product: number;
          default_unit_cost: number;
          standard_shelf_life_days: number;
        }
      | undefined;

    if (!req) {
      throw new Error('Request not found or unauthorized.');
    }

    const neededQty = Math.max(1, req.required_quantity - req.fulfilled_quantity);
    const isBlood = req.is_blood_product === 1;

    // Check existing usable inventory at receiving hospital
    const invRow = this.db
      .prepare(`
        SELECT COALESCE(SUM(available_quantity), 0) as usable_qty
        FROM inventory_batches
        WHERE organization_id = ? AND resource_id = ? AND date(expiry_date) >= date('now')
      `)
      .get(input.organizationId, req.resource_id) as { usable_qty: number };
    const existingUsableInventory = invRow.usable_qty || 0;

    // Check if hospital has a consented 72h forecast for expected daily consumption; otherwise use declared hospital estimate
    const consent = this.db
      .prepare(`SELECT consented FROM forecasting_consents WHERE organization_id = ?`)
      .get(input.organizationId) as { consented: number } | undefined;

    let dailyConsumption = input.expectedDailyConsumptionOverride || req.expected_daily_consumption || 5;
    let consumptionSource: 'forecast' | 'hospital_declared_estimate' = 'hospital_declared_estimate';

    if (consent?.consented === 1 && !input.expectedDailyConsumptionOverride) {
      const fRow = this.db
        .prepare(`
          SELECT predicted_demand FROM forecast_results
          WHERE organization_id = ? AND resource_id = ? AND horizon_hours = 72
          ORDER BY id DESC LIMIT 1
        `)
        .get(input.organizationId, req.resource_id) as { predicted_demand: number } | undefined;
      if (fRow) {
        dailyConsumption = Math.max(0.5, Math.round((fRow.predicted_demand / 3) * 10) / 10);
        consumptionSource = 'forecast';
      }
    }

    const matchResult = this.matchingEngine.findMatchesForRequest(req.id, input.organizationId);
    const topMatch = matchResult.eligibleMatches[0] || null;

    // Special medical transfer handling for blood products (never treat blood as commercial merchandise)
    if (isBlood) {
      const redistQty = matchResult.totalAllocatable;
      const redistHours = topMatch ? topMatch.estimatedDeliveryHours : 0;
      const redistShelf = topMatch ? topMatch.remainingShelfLifeDays : 0;
      const redistTransport = matchResult.eligibleMatches
        .filter((m) => m.allocatedQuantity > 0)
        .reduce((acc, m) => acc + m.transportCost, 0);

      const expectedConsumptionBeforeExpiry = topMatch
        ? Math.min(neededQty, Math.floor(Math.max(0, redistShelf - redistHours / 24) * dailyConsumption))
        : 0;

      const recommendation =
        redistQty >= neededQty
          ? 'Medical Transfer Only'
          : redistQty > 0
          ? 'Split Allocation'
          : 'Escalate to Regional Blood Center';

      const rationale =
        redistQty > 0
          ? `Blood products are coordinated strictly through clinical blood-bank transfers rather than commercial purchasing. ${redistQty} ${req.unit} matched across ${matchResult.eligibleMatches.filter((m) => m.allocatedQuantity > 0).length} verified blood bank(s) with validated cold-chain compatibility and ${redistShelf}d shelf life.`
          : 'No eligible blood bank surplus met compatibility, shelf-life, and cold-chain constraints. Escalate request to regional blood depository dispatch.';

      this.db
        .prepare(`
          INSERT INTO procurement_comparisons (
            request_id, organization_id, resource_id, fresh_unit_cost, fresh_transport_cost,
            fresh_delivery_hours, fresh_shelf_life_days, redistribution_unit_cost,
            redistribution_transport_cost, redistribution_delivery_hours, redistribution_shelf_life_days,
            existing_usable_inventory, expected_consumption_before_expiry, potential_expiry_loss,
            net_financial_benefit, recommendation, rationale, is_blood_product
          ) VALUES (?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 1)
        `)
        .run(
          req.id,
          input.organizationId,
          req.resource_id,
          req.standard_shelf_life_days,
          req.default_unit_cost,
          redistTransport,
          redistHours,
          redistShelf,
          existingUsableInventory,
          expectedConsumptionBeforeExpiry,
          recommendation,
          rationale
        );

      return {
        requestId: req.id,
        resourceName: req.resource_name,
        unit: req.unit,
        isBloodProduct: true,
        neededQty,
        existingUsableInventory,
        dailyConsumption,
        consumptionSource,
        quoteSourceLabel: 'Clinical Blood Bank Cost-Recovery Schedule (Non-Commercial)',
        redistribution: {
          availableQty: redistQty,
          processingCostPerUnit: req.default_unit_cost,
          transportCost: Math.round(redistTransport * 100) / 100,
          deliveryHours: redistHours,
          remainingShelfLifeDays: redistShelf,
          expectedConsumptionBeforeExpiry,
        },
        freshProcurement: null,
        potentialExpiryLoss: 0,
        netFinancialBenefit: 0,
        recommendation,
        rationale,
      };
    }

    // Medicine / Critical Consumable Comparison
    const freshUnitCost = input.freshUnitCost ?? Math.round(req.default_unit_cost * 1.12 * 100) / 100;
    const freshTransportCost = input.freshTransportCost ?? 65.0;
    const freshDeliveryHours = input.freshDeliveryHours ?? (req.urgency === 'critical' ? 24 : 48);
    const freshShelfLifeDays = input.freshShelfLifeDays ?? req.standard_shelf_life_days;

    const freshTotalCost = neededQty * freshUnitCost + freshTransportCost;

    const redistQty = matchResult.totalAllocatable;
    const allocMatches = matchResult.eligibleMatches.filter((m) => m.allocatedQuantity > 0);
    const redistUnitCost = topMatch ? topMatch.unitCost : req.default_unit_cost;
    const redistPurchaseCost = allocMatches.reduce((sum, m) => sum + m.allocatedQuantity * m.unitCost, 0);
    const redistTransportCost = allocMatches.reduce((sum, m) => sum + m.transportCost, 0);
    const redistHours = topMatch ? topMatch.estimatedDeliveryHours : 999;
    const redistShelf = topMatch ? topMatch.remainingShelfLifeDays : 0;

    // Account for existing inventory + expected consumption before expiry to guard against wastage transfer
    const usableDays = Math.max(0, redistShelf - redistHours / 24);
    const totalCapacityBeforeExpiry = Math.floor(usableDays * dailyConsumption);
    const expectedConsumptionBeforeExpiry = Math.max(0, totalCapacityBeforeExpiry - existingUsableInventory);
    const unconsumedUnits = Math.max(0, redistQty - expectedConsumptionBeforeExpiry);
    const potentialExpiryLoss = Math.round(unconsumedUnits * redistUnitCost * 100) / 100;

    const effectiveRedistCost = redistPurchaseCost + redistTransportCost + potentialExpiryLoss;
    const comparableFreshCost = redistQty * freshUnitCost + freshTransportCost;
    const netFinancialBenefit =
      redistQty > 0 ? Math.round((comparableFreshCost - effectiveRedistCost) * 100) / 100 : 0;

    let recommendation: 'Redistribute' | 'Procure Fresh' | 'Split Allocation' = 'Procure Fresh';
    let rationale = '';

    if (redistQty === 0) {
      recommendation = 'Procure Fresh';
      rationale =
        'No eligible redistribution surplus satisfied safety, storage, deadline, and consumption-before-expiry constraints. Fresh-stock procurement is recommended.';
    } else if (potentialExpiryLoss > comparableFreshCost * 0.2 || expectedConsumptionBeforeExpiry < redistQty * 0.6) {
      recommendation = 'Procure Fresh';
      rationale = `Redistribution rejected on financial/wastage grounds: existing stock (${existingUsableInventory} ${req.unit}) plus ${redistShelf}d shelf life yields ~$${potentialExpiryLoss.toFixed(2)} potential expiry loss. Fresh procurement avoids wastage.`;
    } else if (req.urgency === 'critical' && redistHours < freshDeliveryHours && redistQty >= neededQty) {
      recommendation = 'Redistribute';
      rationale = `Redistribution delivers ${redistQty} ${req.unit} in ${redistHours}h (vs ${freshDeliveryHours}h fresh) with $${netFinancialBenefit.toFixed(2)} net benefit and zero projected expiry loss.`;
    } else if (redistQty < neededQty && netFinancialBenefit > 0) {
      recommendation = 'Split Allocation';
      rationale = `Redistribute ${redistQty} ${req.unit} from verified network surplus (net benefit $${netFinancialBenefit.toFixed(2)}) and procure remaining ${neededQty - redistQty} ${req.unit} fresh.`;
    } else if (netFinancialBenefit > 0) {
      recommendation = 'Redistribute';
      rationale = `Redistribution saves $${netFinancialBenefit.toFixed(2)} over fresh procurement after accounting for transport ($${redistTransportCost.toFixed(2)}) and consumption-before-expiry validation.`;
    } else {
      recommendation = 'Procure Fresh';
      rationale = `Fresh-stock procurement ($${freshTotalCost.toFixed(2)}) offers lower total cost and longer shelf life (${freshShelfLifeDays}d) than redistribution.`;
    }

    this.db
      .prepare(`
        INSERT INTO procurement_comparisons (
          request_id, organization_id, resource_id, fresh_unit_cost, fresh_transport_cost,
          fresh_delivery_hours, fresh_shelf_life_days, redistribution_unit_cost,
          redistribution_transport_cost, redistribution_delivery_hours, redistribution_shelf_life_days,
          existing_usable_inventory, expected_consumption_before_expiry, potential_expiry_loss,
          net_financial_benefit, recommendation, rationale, is_blood_product
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `)
      .run(
        req.id,
        input.organizationId,
        req.resource_id,
        freshUnitCost,
        freshTransportCost,
        freshDeliveryHours,
        freshShelfLifeDays,
        redistUnitCost,
        redistTransportCost,
        redistHours,
        redistShelf,
        existingUsableInventory,
        expectedConsumptionBeforeExpiry,
        potentialExpiryLoss,
        netFinancialBenefit,
        recommendation,
        rationale
      );

    return {
      requestId: req.id,
      resourceName: req.resource_name,
      unit: req.unit,
      isBloodProduct: false,
      neededQty,
      existingUsableInventory,
      dailyConsumption,
      consumptionSource,
      quoteSourceLabel: input.quoteSourceLabel || 'Synthetic Reference Supplier Quotation (No Live Manufacturer API)',
      redistribution: {
        availableQty: redistQty,
        unitCost: redistUnitCost,
        purchaseCost: Math.round(redistPurchaseCost * 100) / 100,
        transportCost: Math.round(redistTransportCost * 100) / 100,
        deliveryHours: topMatch ? redistHours : null,
        remainingShelfLifeDays: topMatch ? redistShelf : null,
        expectedConsumptionBeforeExpiry,
      },
      freshProcurement: {
        unitCost: freshUnitCost,
        transportCost: freshTransportCost,
        totalCost: Math.round(freshTotalCost * 100) / 100,
        deliveryHours: freshDeliveryHours,
        shelfLifeDays: freshShelfLifeDays,
      },
      potentialExpiryLoss,
      netFinancialBenefit,
      recommendation,
      rationale,
    };
  }
}
