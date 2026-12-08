import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import {
  DuplicateCriteria,
  findMatchingCustomer,
  getNextCustomerCodeNumber,
  normalizeWhitespace,
} from '@/lib/customer-dedup';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { customers, duplicateStrategy = 'SKIP', duplicateCriteria = 'NAME_OR_PHONE' } = await req.json();
    
    if (!Array.isArray(customers) || customers.length === 0) {
      return errorResponse('No customers provided', 400);
    }

    const existingCustomers = await prisma.customer.findMany({
      select: {
        id: true,
        customerId: true,
        name: true,
        ownerName: true,
        phone: true,
        whatsapp: true,
        email: true,
        gstNumber: true,
        address: true,
        district: true,
        state: true,
        pincode: true,
        route: true,
        type: true,
        creditLimit: true,
        status: true,
        notes: true,
        sellingPrice: true,
        lastPurchaseDate: true,
        nextFollowupDate: true,
      },
    });

    const createdCustomers: any[] = [];
    const trackedCustomers = [...existingCustomers];
    let countOffset = getNextCustomerCodeNumber(existingCustomers, existingCustomers.length);

    // Process all inside a transaction for efficiency
    const result = await prisma.$transaction(async (tx) => {
      for (const c of customers) {
        const cleanName = normalizeWhitespace(c.name) || 'Unknown';
        let lastPurchaseDate = null;
        if (c.lastPurchaseDate) {
          const d = new Date(c.lastPurchaseDate);
          if (!isNaN(d.getTime())) lastPurchaseDate = d.toISOString();
        }
        
        let nextFollowupDate = null;
        if (c.nextFollowupDate) {
          const d = new Date(c.nextFollowupDate);
          if (!isNaN(d.getTime())) nextFollowupDate = d.toISOString();
        }

        const existingCustomer = findMatchingCustomer(
          trackedCustomers,
          { name: cleanName, phone: c.phone, district: c.district },
          duplicateCriteria as DuplicateCriteria
        );

        if (existingCustomer) {
          if (duplicateStrategy === 'SKIP') {
            continue; // Skip this record
          } else if (duplicateStrategy === 'OVERWRITE') {
            // Overwrite existing record
            const updatedCustomer = await tx.customer.update({
              where: { id: existingCustomer.id },
              data: {
                name: cleanName || existingCustomer.name,
                ownerName: c.ownerName || existingCustomer.ownerName,
                phone: c.phone || existingCustomer.phone,
                whatsapp: c.whatsapp || existingCustomer.whatsapp,
                email: c.email || existingCustomer.email,
                gstNumber: c.gstNumber || existingCustomer.gstNumber,
                address: c.address || existingCustomer.address,
                district: c.district || existingCustomer.district,
                state: c.state || existingCustomer.state,
                pincode: c.pincode || existingCustomer.pincode,
                route: c.route || existingCustomer.route,
                type: c.type || existingCustomer.type,
                creditLimit: c.creditLimit ? Number(c.creditLimit) : existingCustomer.creditLimit,
                status: c.status || existingCustomer.status,
                notes: c.notes || existingCustomer.notes,
                sellingPrice: c.sellingPrice ? Number(c.sellingPrice) : existingCustomer.sellingPrice,
                lastPurchaseDate: lastPurchaseDate || existingCustomer.lastPurchaseDate,
                nextFollowupDate: nextFollowupDate || existingCustomer.nextFollowupDate,
              }
            });
            createdCustomers.push(updatedCustomer);
            continue;
          }
        }

        // If no duplicate found or not handled, create new
        const customerId = `CUST-${String(countOffset).padStart(4, '0')}`;
        
        const newCustomer = await tx.customer.create({
          data: {
            customerId,
            name: cleanName,
            ownerName: c.ownerName || '',
            phone: c.phone || '',
            whatsapp: c.whatsapp || '',
            email: c.email || '',
            gstNumber: c.gstNumber || '',
            address: c.address || '',
            district: c.district || '',
            state: c.state || '',
            pincode: c.pincode || '',
            route: c.route || '',
            type: c.type || 'RETAILER',
            creditLimit: Number(c.creditLimit) || 50000,
            status: c.status || 'ACTIVE',
            notes: c.notes || '',
            sellingPrice: Number(c.sellingPrice) || 0,
            lastPurchaseDate,
            nextFollowupDate,
          }
        });

        trackedCustomers.push(newCustomer);
        createdCustomers.push(newCustomer);
        countOffset++;
      }
      return createdCustomers;
    });

    return jsonResponse({ count: result.length }, 201, 'Customers imported successfully');
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to import customers', 400);
  }
}
