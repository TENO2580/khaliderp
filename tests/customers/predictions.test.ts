import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  calculateCustomerPredictions,
  normalizePhoneForCall,
  normalizePhoneForWhatsApp,
  parseValidOrderDate,
  PredictionCustomerInput,
} from '@/lib/customer-predictions';
import { formatDate, formatDateTime } from '@/lib/utils';

const NOW = new Date('2026-12-15T09:00:00.000Z');

describe('Customer Stock Run-Out Predictions & Reminder Engine', () => {
  it('never generates Unix epoch 1970 or Invalid Date when deliveryDate is null', () => {
    const customers: PredictionCustomerInput[] = [
      {
        id: 'cust-1',
        name: 'NR TRADERS',
        type: 'WHOLESALER',
        status: 'ACTIVE',
        phone: '9876543210',
        salesOrders: [
          {
            orderNumber: 'SO-1',
            status: 'DELIVERED',
            orderDate: '2026-10-02T00:00:00.000Z',
            deliveryDate: null,
            items: [
              {
                quantity: 60,
                weightPerUnit: 1,
                totalWeightKg: 60,
                product: { name: 'WHITE CANDLE', weightKg: 1 },
              },
            ],
          },
          {
            orderNumber: 'SO-2',
            status: 'DELIVERED',
            orderDate: '2026-11-26T00:00:00.000Z',
            deliveryDate: '2026-11-26T00:00:00.000Z',
            items: [
              {
                quantity: 60,
                weightPerUnit: 1,
                totalWeightKg: 60,
                product: { name: 'WHITE CANDLE', weightKg: 1 },
              },
            ],
          },
        ],
      },
      {
        id: 'cust-2',
        name: 'MK TRADES',
        type: 'DISTRIBUTOR',
        status: 'ACTIVE',
        salesOrders: [
          {
            orderNumber: 'SO-3',
            status: 'DELIVERED',
            orderDate: '2026-10-08T00:00:00.000Z',
            deliveryDate: null,
            items: [
              {
                quantity: 60,
                weightPerUnit: 1,
                totalWeightKg: 60,
                product: { name: 'WHITE CANDLE', weightKg: 1 },
              },
            ],
          },
        ],
      },
    ];

    const { predictions } = calculateCustomerPredictions(customers, NOW);
    expect(predictions).toHaveLength(2);

    const nr = predictions.find((p) => p.name === 'NR TRADERS')!;
    expect(new Date(nr.lastOrderDate).getUTCFullYear()).toBe(2026);
    expect(nr.lastOrderDate.slice(0, 10)).toBe('2026-11-26');
    expect(new Date(nr.estimatedRunOutDate).getUTCFullYear()).toBe(2027);
    expect(nr.avgCycleDays).toBe(55);
    expect(nr.daysUntilRunOut).toBeGreaterThan(30);
    expect(nr.status).toBe('HEALTHY');

    const mk = predictions.find((p) => p.name === 'MK TRADES')!;
    expect(mk.lastOrderDate.slice(0, 10)).toBe('2026-10-08');
    expect(new Date(mk.estimatedRunOutDate).getUTCFullYear()).toBeGreaterThanOrEqual(2026);
    expect(formatDate(null)).toBe('-');
    expect(formatDate(new Date(0))).toBe('-');
    expect(formatDateTime(new Date(0))).toBe('-');
    expect(parseValidOrderDate(new Date(0))).toBeNull();
  });

  it('merges same-trip split dispatches so same-day orders do not fabricate 1-day interval spikes', () => {
    const customers: PredictionCustomerInput[] = [
      {
        id: 'union-id',
        name: 'UNION',
        type: 'RETAILER',
        status: 'ACTIVE',
        salesOrders: [
          {
            orderNumber: 'SO-106',
            status: 'DELIVERED',
            orderDate: '2026-10-08T00:00:00.000Z',
            deliveryDate: '2026-10-12T00:00:00.000Z',
            items: [{ quantity: 145, weightPerUnit: 1, totalWeightKg: 145, product: { name: 'WHITE CANDLE' } }],
          },
          {
            orderNumber: 'SO-107',
            status: 'DELIVERED',
            orderDate: '2026-10-08T00:00:00.000Z',
            deliveryDate: null,
            items: [{ quantity: 150, weightPerUnit: 0.024, totalWeightKg: 3.6, product: { name: '2 RS CASE' } }],
          },
          {
            orderNumber: 'SO-108',
            status: 'DELIVERED',
            orderDate: '2026-10-08T00:00:00.000Z',
            deliveryDate: null,
            items: [{ quantity: 150, weightPerUnit: 0.072, totalWeightKg: 10.8, product: { name: '5 RS CASE' } }],
          },
        ],
      },
    ];

    const { predictions } = calculateCustomerPredictions(customers, NOW);
    expect(predictions).toHaveLength(1);
    const union = predictions[0];

    expect(union.orderCount).toBe(1);
    expect(union.rawOrderCount).toBe(3);
    expect(union.lastOrderQty).toBeCloseTo(159.4, 1);
    expect(union.lastOrderDate.slice(0, 10)).toBe('2026-10-12');
    expect(union.confidence).toBe('LOW');
  });

  it('excludes CANCELLED/RETURNED orders and subtracts partially returned quantities', () => {
    const customers: PredictionCustomerInput[] = [
      {
        id: 'ret-1',
        name: 'ALPHA SHOP',
        type: 'RETAILER',
        status: 'ACTIVE',
        salesOrders: [
          {
            status: 'CANCELLED',
            orderDate: '2026-12-10T00:00:00.000Z',
            items: [{ quantity: 200, weightPerUnit: 1, totalWeightKg: 200 }],
          },
          {
            status: 'RETURNED',
            orderDate: '2026-12-08T00:00:00.000Z',
            items: [{ quantity: 100, weightPerUnit: 1, totalWeightKg: 100 }],
          },
          {
            status: 'DELIVERED',
            orderDate: '2026-11-20T00:00:00.000Z',
            deliveryDate: '2026-11-20T00:00:00.000Z',
            items: [{ quantity: 40, returnedQty: 10, weightPerUnit: 1, totalWeightKg: 40 }],
          },
        ],
      },
    ];

    const { predictions } = calculateCustomerPredictions(customers, NOW);
    expect(predictions).toHaveLength(1);
    expect(predictions[0].lastOrderQty).toBe(30);
    expect(predictions[0].lastOrderDate.slice(0, 10)).toBe('2026-11-20');
  });

  it('protects against extreme trial-to-bulk shifts predicting years into the future', () => {
    const customers: PredictionCustomerInput[] = [
      {
        id: 'priya',
        name: 'PRIYA SUPER MARKET',
        type: 'RETAILER',
        status: 'ACTIVE',
        salesOrders: [
          {
            status: 'DELIVERED',
            orderDate: '2026-08-20T00:00:00.000Z',
            deliveryDate: '2026-08-20T00:00:00.000Z',
            items: [{ quantity: 3.23, weightPerUnit: 1, totalWeightKg: 3.23, product: { name: 'TORCH BIG' } }],
          },
          {
            status: 'DELIVERED',
            orderDate: '2026-12-12T00:00:00.000Z',
            deliveryDate: null,
            items: [{ quantity: 60, weightPerUnit: 1, totalWeightKg: 60, product: { name: 'WHITE CANDLE' } }],
          },
        ],
      },
    ];

    const { predictions } = calculateCustomerPredictions(customers, NOW);
    const priya = predictions[0];
    expect(priya.estimatedStockDays).toBeLessThanOrEqual(90);
    expect(priya.daysUntilRunOut).toBeGreaterThan(20);
    expect(priya.daysUntilRunOut).toBeLessThanOrEqual(90);
    expect(priya.status).toBe('HEALTHY');
  });

  it('separates dormant accounts (>30d overdue) from active critical accounts and sorts reminders first', () => {
    const customers: PredictionCustomerInput[] = [
      {
        id: 'old-dormant',
        name: 'OLD BUYER',
        type: 'RETAILER',
        status: 'ACTIVE',
        salesOrders: [
          {
            status: 'DELIVERED',
            orderDate: '2026-07-27T00:00:00.000Z',
            deliveryDate: '2026-07-27T00:00:00.000Z',
            items: [{ quantity: 9, weightPerUnit: 1, totalWeightKg: 9 }],
          },
        ],
      },
      {
        id: 'active-repeat',
        name: 'LAVANYA',
        type: 'RETAILER',
        status: 'ACTIVE',
        phone: '9876543210',
        salesOrders: [
          {
            status: 'DELIVERED',
            orderDate: '2026-09-09T00:00:00.000Z',
            items: [{ quantity: 30, weightPerUnit: 1, totalWeightKg: 30 }],
          },
          {
            status: 'DELIVERED',
            orderDate: '2026-10-09T00:00:00.000Z',
            items: [{ quantity: 30, weightPerUnit: 1, totalWeightKg: 30 }],
          },
          {
            status: 'DELIVERED',
            orderDate: '2026-11-12T00:00:00.000Z',
            items: [{ quantity: 30, weightPerUnit: 1, totalWeightKg: 30 }],
          },
        ],
      },
      {
        id: 'reminder-due',
        name: 'FOLLOWUP DUE SHOP',
        type: 'RETAILER',
        status: 'ACTIVE',
        nextFollowupDate: '2026-12-15T00:00:00.000Z',
        salesOrders: [
          {
            status: 'DELIVERED',
            orderDate: '2026-12-10T00:00:00.000Z',
            items: [{ quantity: 50, weightPerUnit: 1, totalWeightKg: 50 }],
          },
        ],
      },
    ];

    const { predictions, summary } = calculateCustomerPredictions(customers, NOW);
    expect(summary.dormant).toBe(1);
    expect(summary.critical).toBe(1);
    expect(summary.healthy).toBe(1);
    expect(summary.remindersDue).toBe(1);

    // Due scheduled reminder floats first; dormant accounts sort after healthy/active items.
    expect(predictions[0].id).toBe('reminder-due');
    expect(predictions[0].isReminderDue).toBe(true);
    expect(predictions[1].id).toBe('active-repeat');
    expect(predictions[1].status).toBe('CRITICAL');
    expect(predictions[2].id).toBe('old-dormant');
    expect(predictions[2].status).toBe('DORMANT');
  });

  it('normalizes phone numbers cleanly for WhatsApp and tel links', () => {
    expect(normalizePhoneForWhatsApp('9876543210')).toBe('919876543210');
    expect(normalizePhoneForWhatsApp('098765-43210')).toBe('919876543210');
    expect(normalizePhoneForWhatsApp('+91 98765 43210')).toBe('919876543210');
    expect(normalizePhoneForWhatsApp('123')).toBeNull();

    expect(normalizePhoneForCall('9876543210')).toBe('+919876543210');
    expect(normalizePhoneForCall('+91 98765 43210')).toBe('+919876543210');
  });
});

describe('Stock Predictions & Follow-Up API Handlers (Mocked DB)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('validates followup creation payload and logs reminder in a transaction without touching live DB', async () => {
    vi.resetModules();

    const mockTx = {
      customerFollowup: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({
          id: 'fu-1',
          customerId: 'c-1',
          type: 'WHATSAPP',
          notes: 'Reminded for 60 kg refill',
          nextDate: new Date('2026-12-22T00:00:00.000Z'),
        }),
      },
      customer: {
        update: vi.fn().mockResolvedValue({
          id: 'c-1',
          name: 'THARAKAN FANCY STORES',
          customerId: 'CUST-0010',
          nextFollowupDate: new Date('2026-12-22T00:00:00.000Z'),
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'al-1' }),
      },
    };

    const mockPrisma = {
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'c-1',
          customerId: 'CUST-0010',
          name: 'THARAKAN FANCY STORES',
          nextFollowupDate: null,
        }),
      },
      $transaction: vi.fn((cb: any) => cb(mockTx)),
    };

    vi.doMock('@/lib/db', () => ({ default: mockPrisma }));
    vi.doMock('@/lib/middleware-server', async () => {
      const actual = await vi.importActual<typeof import('@/lib/middleware-server')>(
        '@/lib/middleware-server'
      );
      return {
        ...actual,
        authenticateRequest: vi.fn().mockResolvedValue({
          user: { id: 'u-1', name: 'Tester', email: 'test@khaliderp.local', role: 'ADMIN' },
          error: null,
        }),
      };
    });

    const { POST } = await import('@/app/api/customers/followups/route');
    const req = new Request('http://localhost:3000/api/customers/followups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'c-1',
        type: 'WHATSAPP',
        notes: 'Reminded for 60 kg refill',
        nextDate: '2026-12-22',
      }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.followup.type).toBe('WHATSAPP');
    expect(mockTx.customerFollowup.create).toHaveBeenCalledTimes(1);
    expect(mockTx.customer.update).toHaveBeenCalledTimes(1);
    expect(mockTx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('supports GET predictions filtering, POST alert deduplication, and PATCH reminder reschedule/clear', async () => {
    vi.resetModules();

    const createManyMock = vi.fn().mockResolvedValue({ count: 1 });
    const createDigestMock = vi.fn().mockResolvedValue({ id: 'digest-1' });
    const mockTx = {
      customerFollowup: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      customer: {
        update: vi.fn().mockResolvedValue({
          id: 'c-due',
          name: 'KAPPIL STORE',
          nextFollowupDate: null,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'al-2' }),
      },
    };

    const mockPrisma = {
      customer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'c-due',
            customerId: 'CUST-0001',
            name: 'KAPPIL STORE',
            ownerName: null,
            type: 'WHOLESALER',
            status: 'ACTIVE',
            phone: '8156998852',
            whatsapp: null,
            route: 'MUKKAM',
            district: 'KOZHIKODE',
            nextFollowupDate: null,
            lastPurchaseDate: null,
            salesOrders: [
              {
                id: 'o-1',
                orderNumber: 'SO-1',
                status: 'DELIVERED',
                orderDate: new Date(Date.now() - 80 * 86_400_000),
                deliveryDate: null,
                totalAmount: 5000,
                items: [{ quantity: 30, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 30, product: { name: 'WHITE CANDLE', unit: 'KG', weightKg: 1 } }],
              },
              {
                id: 'o-2',
                orderNumber: 'SO-2',
                status: 'DELIVERED',
                orderDate: new Date(Date.now() - 39 * 86_400_000),
                deliveryDate: null,
                totalAmount: 5000,
                items: [{ quantity: 30, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 30, product: { name: 'WHITE CANDLE', unit: 'KG', weightKg: 1 } }],
              },
            ],
            followups: [],
          },
          {
            id: 'c-already-notified',
            customerId: 'CUST-0002',
            name: 'LAVANYA',
            ownerName: null,
            type: 'RETAILER',
            status: 'ACTIVE',
            phone: '9447338767',
            whatsapp: null,
            route: null,
            district: null,
            nextFollowupDate: null,
            lastPurchaseDate: null,
            salesOrders: [
              {
                id: 'o-3',
                orderNumber: 'SO-3',
                status: 'DELIVERED',
                orderDate: new Date(Date.now() - 60 * 86_400_000),
                deliveryDate: null,
                totalAmount: 5000,
                items: [{ quantity: 30, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 30, product: { name: 'WHITE CANDLE', unit: 'KG', weightKg: 1 } }],
              },
              {
                id: 'o-4',
                orderNumber: 'SO-4',
                status: 'DELIVERED',
                orderDate: new Date(Date.now() - 35 * 86_400_000),
                deliveryDate: null,
                totalAmount: 5000,
                items: [{ quantity: 30, returnedQty: 0, weightPerUnit: 1, totalWeightKg: 30, product: { name: 'WHITE CANDLE', unit: 'KG', weightKg: 1 } }],
              },
            ],
            followups: [],
          },
        ]),
        findUnique: vi.fn().mockResolvedValue({
          id: 'c-due',
          name: 'KAPPIL STORE',
          nextFollowupDate: new Date('2026-12-20T00:00:00.000Z'),
        }),
      },
      notification: {
        findMany: vi.fn().mockResolvedValue([
          { referenceId: 'c-already-notified', metadata: { alertStage: 'STOCK_OVERDUE' } },
          // c-due was previously warned early, now escalated to FINISHING_SOON so it SHOULD re-notify!
          { referenceId: 'c-due', metadata: { alertStage: 'EARLY_WARNING' } },
        ]),
        findFirst: vi.fn().mockResolvedValue(null),
        createMany: createManyMock,
        create: createDigestMock,
      },
      $transaction: vi.fn((cb: any) => cb(mockTx)),
    };

    vi.doMock('@/lib/db', () => ({ default: mockPrisma }));
    vi.doMock('@/lib/middleware-server', async () => {
      const actual = await vi.importActual<typeof import('@/lib/middleware-server')>(
        '@/lib/middleware-server'
      );
      return {
        ...actual,
        authenticateRequest: vi.fn().mockResolvedValue({
          user: { id: 'u-1', name: 'Admin', email: 'admin@khaliderp.local', role: 'SUPER_ADMIN' },
          error: null,
        }),
      };
    });

    const { GET, POST } = await import('@/app/api/customers/predictions/route');
    const { PATCH } = await import('@/app/api/customers/followups/route');

    const getRes = await GET(new Request('http://localhost:3000/api/customers/predictions?includeMeta=true&status=ACTION&confidence=REPEAT') as any);
    const getBody = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getBody.data.predictions.length).toBeGreaterThanOrEqual(1);
    expect(getBody.data.predictions[0].recommendedOrderKg).toBe(30);
    expect(getBody.data.summary.repeatCustomers).toBe(2);

    const postRes = await POST(
      new Request('http://localhost:3000/api/customers/predictions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ includeWarning: true, includeDigest: true }),
      }) as any
    );
    const postBody = await postRes.json();
    expect(postRes.status).toBe(200);
    expect(postBody.data.createdCount).toBe(1);
    expect(postBody.data.skippedCount).toBe(1);
    expect(postBody.data.digestCreated).toBe(true);
    expect(createManyMock).toHaveBeenCalledTimes(1);
    expect(createDigestMock).toHaveBeenCalledTimes(1);

    const payloadRows = createManyMock.mock.calls[0][0].data;
    expect(payloadRows[0].role).toBe('ADMIN');
    expect(payloadRows[0].metadata.whatsappNumber).toBe('918156998852');
    expect(payloadRows[0].metadata.recommendedOrderKg).toBe(30);

    const patchRes = await PATCH(
      new Request('http://localhost:3000/api/customers/followups', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customerId: 'c-due', action: 'clearReminder' }),
      }) as any
    );
    expect(patchRes.status).toBe(200);
    expect(mockTx.customerFollowup.updateMany).toHaveBeenCalledTimes(1);
  });

  it('allows SUPER_ADMIN to read ADMIN-targeted stock alert notifications', async () => {
    vi.resetModules();

    const findManyMock = vi.fn().mockResolvedValue([
      {
        id: 'n-1',
        role: 'ADMIN',
        module: 'CUSTOMERS',
        category: 'STOCK_ALERT',
        priority: 'HIGH',
        title: 'Stock May Be Over: LAVANYA',
        message: '60 kg estimated finished.',
        isRead: false,
        createdAt: new Date('2026-12-15T09:00:00.000Z'),
      },
    ]);
    const countMock = vi.fn().mockResolvedValue(1);

    vi.doMock('@/lib/db', () => ({
      default: {
        notification: {
          findMany: findManyMock,
          count: countMock,
        },
      },
    }));
    vi.doMock('@/lib/middleware-server', async () => {
      const actual = await vi.importActual<typeof import('@/lib/middleware-server')>(
        '@/lib/middleware-server'
      );
      return {
        ...actual,
        authenticateRequest: vi.fn().mockResolvedValue({
          user: { id: 'u-sa', name: 'Tenogte', email: 'tenogte@khaliderp.local', role: 'SUPER_ADMIN' },
          error: null,
        }),
      };
    });

    const { GET: getNotifications } = await import('@/app/api/notifications/route');
    const res = await getNotifications(
      new Request('http://localhost:3000/api/notifications?limit=15&module=CUSTOMERS') as any
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.data).toHaveLength(1);
    expect(body.data.pagination.unreadCount).toBe(1);
    const whereArg = findManyMock.mock.calls[0][0].where;
    expect(whereArg.OR).toEqual([
      { userId: 'u-sa' },
      { role: { in: ['SUPER_ADMIN', 'ADMIN'] } },
    ]);
  });
});
