import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  buildDriverTripSheet,
  buildFieldRoutesData,
  findByDestination,
  formatLocationLabel,
  normalizeLocationKey,
  RouteCustomerSource,
} from '@/lib/field-routes';

const SAMPLE_CUSTOMERS: RouteCustomerSource[] = [
  {
    id: 'c1',
    customerId: 'CUST-0001',
    name: 'BIG MART',
    district: 'Areekode ',
    phone: '9876543210',
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 1200,
  },
  {
    id: 'c2',
    customerId: 'CUST-0002',
    name: 'MUKKAM SUPERMARKET',
    district: 'MUKKAM',
    phone: '9876543211',
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 0,
  },
  {
    id: 'c3',
    customerId: 'CUST-0003',
    name: '5 STAR TRADERS',
    district: 'OMASSERY',
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 500,
  },
  {
    id: 'c4',
    customerId: 'CUST-0004',
    name: 'ZAM ZAM THIRUVAMADY',
    district: 'THIRUVAMBADY',
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 3500,
  },
  {
    id: 'c5',
    customerId: 'CUST-0005',
    name: 'BALANCE',
    district: null,
    route: null,
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 0,
  },
  {
    id: 'c6',
    customerId: 'CUST-0006',
    name: 'KODUVALLY MART',
    district: 'KODANCHERY',
    type: 'RETAILER',
    status: 'ACTIVE',
    outstanding: 250,
  },
];

describe('Field Routes Location Normalization & Corridor Engine', () => {
  it('normalizes location case, spaces, and common spelling variants', () => {
    expect(normalizeLocationKey(' Areekode  ')).toBe('areekode');
    expect(normalizeLocationKey('EDAVANNAPPARA')).toBe('edavannapara');
    expect(normalizeLocationKey('KODANJERY')).toBe('kodanchery');
    expect(formatLocationLabel('THIRUVAMADY')).toBe('Thiruvambady');
    expect(formatLocationLabel('  AREEKODE ')).toBe('Areekode');
  });

  it('auto-matches shops along ordered stops and preserves exact travel order', () => {
    const { routes, areas, unassignedCustomers } = buildFieldRoutesData({
      routeDefinitions: [
        {
          id: 'rte-1',
          name: 'Thiruvambady Line',
          stops: ['Areekode', 'Mukkam', 'Omassery', 'Thiruvambady'],
          updatedAt: '2026-12-15T10:00:00.000Z',
        },
      ],
      customers: SAMPLE_CUSTOMERS,
    });

    expect(routes).toHaveLength(1);
    const route = routes[0];
    expect(route.shopCount).toBe(4);
    expect(route.totalOutstanding).toBe(5200);

    // Must preserve Areekode -> Mukkam -> Omassery -> Thiruvambady travel sequence
    expect(route.shops.map((s) => s.name)).toEqual([
      'BIG MART',
      'MUKKAM SUPERMARKET',
      '5 STAR TRADERS',
      'ZAM ZAM THIRUVAMADY',
    ]);
    expect(route.stopSummaries.map((s) => `${s.order}.${s.stopName}:${s.shopCount}`)).toEqual([
      '1.Areekode:1',
      '2.Mukkam:1',
      '3.Omassery:1',
      '4.Thiruvambady:1',
    ]);

    expect(unassignedCustomers).toHaveLength(1);
    expect(unassignedCustomers[0].name).toBe('BALANCE');
    expect(areas.length).toBeGreaterThanOrEqual(5);
  });

  it('finds matching routes and all corridor shops when searching destination like Thiruvambady', () => {
    const { routes, areas } = buildFieldRoutesData({
      routeDefinitions: [
        {
          id: 'rte-1',
          name: 'Thiruvambady Line',
          stops: ['Areekode', 'Mukkam', 'Omassery', 'Thiruvambady'],
          updatedAt: '2026-12-15T10:00:00.000Z',
        },
      ],
      customers: SAMPLE_CUSTOMERS,
    });

    const match = findByDestination('Thiruvambady', routes, areas);
    expect(match.matchingRoutes).toHaveLength(1);
    expect(match.matchingRoutes[0].name).toBe('Thiruvambady Line');
    expect(match.directShops.map((s) => s.name)).toEqual(['ZAM ZAM THIRUVAMADY']);
    expect(match.corridorShops.map((s) => s.name)).toEqual([
      'BIG MART',
      'MUKKAM SUPERMARKET',
      '5 STAR TRADERS',
      'ZAM ZAM THIRUVAMADY',
    ]);

    const tripSheet = buildDriverTripSheet({
      title: 'Thiruvambady Line',
      stops: match.matchingRoutes[0].stops,
      shops: match.corridorShops,
    });
    expect(tripSheet).toContain('Route: Areekode -> Mukkam -> Omassery -> Thiruvambady');
    expect(tripSheet).toContain('1. BIG MART');
    expect(tripSheet).toContain('4. ZAM ZAM THIRUVAMADY');
  });
});

describe('/api/routes CRUD & Location Assignment Handlers (Mocked DB)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('creates, updates, deletes corridor routes and updates customer location in transactions', async () => {
    vi.resetModules();

    let storedJson = '[]';
    const auditMock = vi.fn().mockResolvedValue({ id: 'al-1' });

    const mockTx = {
      setting: {
        findUnique: vi.fn(async () => ({ key: 'field_route_definitions', value: storedJson })),
        upsert: vi.fn(async ({ create, update }: any) => {
          storedJson = update?.value ?? create?.value ?? '[]';
          return { key: 'field_route_definitions', value: storedJson };
        }),
      },
      customer: {
        update: vi.fn().mockResolvedValue({
          id: 'c5',
          customerId: 'CUST-0005',
          name: 'BALANCE',
          district: 'Omassery',
          route: null,
        }),
      },
      auditLog: {
        create: auditMock,
      },
    };

    const mockPrisma = {
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'c5',
          name: 'BALANCE',
          district: null,
          route: null,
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

    const { POST, PUT, DELETE, PATCH } = await import('@/app/api/routes/route');

    // 1. Create route
    const postRes = await POST(
      new Request('http://localhost:3000/api/routes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Thiruvambady Line',
          stops: ['areekode', 'mukkam', 'omassery', 'thiruvambady'],
        }),
      }) as any
    );
    const postBody = await postRes.json();
    expect(postRes.status).toBe(201);
    expect(postBody.data.stops).toEqual(['Areekode', 'Mukkam', 'Omassery', 'Thiruvambady']);

    const createdId = postBody.data.id;

    // 2. Duplicate route name rejected with 409
    const dupRes = await POST(
      new Request('http://localhost:3000/api/routes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Thiruvambady Line',
          stops: ['Mukkam'],
        }),
      }) as any
    );
    expect(dupRes.status).toBe(409);

    // 3. Edit route stops
    const putRes = await PUT(
      new Request('http://localhost:3000/api/routes', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: createdId,
          name: 'Thiruvambady Corridor',
          stops: ['Areekode', 'Mukkam', 'Omassery', 'Thiruvambady', 'Koodarangi'],
        }),
      }) as any
    );
    const putBody = await putRes.json();
    expect(putRes.status).toBe(200);
    expect(putBody.data.stops).toContain('Koodarangi');

    // 4. Assign location to customer safely via PATCH
    const patchRes = await PATCH(
      new Request('http://localhost:3000/api/routes', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customerId: 'c5', location: 'ommassery' }),
      }) as any
    );
    const patchBody = await patchRes.json();
    expect(patchRes.status).toBe(200);
    expect(patchBody.data.district).toBe('Omassery');

    // 5. Delete route
    const delRes = await DELETE(
      new Request(`http://localhost:3000/api/routes?id=${createdId}`, { method: 'DELETE' }) as any
    );
    expect(delRes.status).toBe(200);
    expect(JSON.parse(storedJson)).toHaveLength(0);
    expect(auditMock).toHaveBeenCalledTimes(4);
  });
});
