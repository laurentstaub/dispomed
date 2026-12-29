/**
 * Performance tests for Dispomed application
 * Run with: npm test -- performance.test.js
 */

import { performance } from 'perf_hooks';

// Helper to measure execution time
function measureTime(fn, label) {
  const start = performance.now();
  const result = fn();
  const end = performance.now();
  const duration = end - start;
  console.log(`${label}: ${duration.toFixed(2)}ms`);
  return { result, duration };
}

// Helper to measure async execution time
async function measureTimeAsync(fn, label) {
  const start = performance.now();
  const result = await fn();
  const end = performance.now();
  const duration = end - start;
  console.log(`${label}: ${duration.toFixed(2)}ms`);
  return { result, duration };
}

describe('Performance Tests', () => {
  describe('Data Processing Performance', () => {
    let dataManager;
    
    beforeAll(async () => {
      global.d3 = jest.requireActual('d3');
      const module = await import('../public/js/01_store_data.js');
      dataManager = module.dataManager;
    });
    
    afterAll(() => {
      delete global.d3;
    });

    test('Monthly chart data processing performance', () => {
      // Two specialities per incident, active from January through June.
      const incidents = Array.from({ length: 1000 }, (_, index) => ({
        status: index % 2 ? 'Rupture' : 'Tension',
        start_date: new Date(2023, 0, 1),
        calculated_end_date: new Date(2023, 5, 30),
        cis_codes: [2 * index, 2 * index + 1],
      }));
      dataManager.setStartDate(new Date(2023, 0, 1));
      dataManager.setEndDate(new Date(2024, 0, 1));

      const { result, duration } = measureTime(
        () => dataManager.processDataMonthlyChart(incidents),
        'Monthly chart processing for 1000 incidents',
      );
      expect(result).toHaveLength(12);
      expect(result[0]).toEqual({ date: '2023-01-01', rupture: 1000, tension: 1000 });
      expect(result[6]).toEqual({ date: '2023-07-01', rupture: 0, tension: 0 });
      expect(result[11].date).toBe('2023-12-01');
      expect(duration).toBeLessThan(performanceBenchmarks.frontend.dataProcessing.maxDuration);
    });

    test('Product deduplication performance', () => {
      const mockData = generateMockIncidents(5000);
      
      const { duration } = measureTime(() => {
        dataManager.setProducts(mockData);
        return dataManager.getProducts();
      }, 'Product deduplication for 5000 items');
      
      // Should complete within 50ms
      expect(duration).toBeLessThan(50);
    });
  });
  
  describe('Frontend Rendering Performance', () => {
    test('DOM manipulation performance simulation', () => {
      // Simulate creating many DOM elements
      const numElements = 500;
      
      const { duration } = measureTime(() => {
        const container = document.createElement('div');
        for (let i = 0; i < numElements; i++) {
          const row = document.createElement('div');
          row.className = 'maintbl-row-modern';
          row.innerHTML = `
            <span>Status ${i}</span>
            <a href="#">Product ${i}</a>
            <svg width="100" height="20"></svg>
          `;
          container.appendChild(row);
        }
        return container;
      }, `Creating ${numElements} table rows`);
      
      // Should complete within 100ms
      expect(duration).toBeLessThan(100);
    });
  });
  
  describe('API Response Time', () => {
    test('API endpoint response times', async () => {
      const endpoints = [
        { url: '/api/incidents?monthsToShow=12', name: 'Incidents (12 months)' },
        { url: '/api/config', name: 'Config' },
      ];
      
      for (const endpoint of endpoints) {
        const { duration } = await measureTimeAsync(async () => {
          const response = await fetch(`http://localhost:3000${endpoint.url}`);
          return response.json();
        }, `API ${endpoint.name}`);
        
        // API responses should be under 200ms
        expect(duration).toBeLessThan(200);
      }
    });
  });
  
  describe('Memory Usage', () => {
    test('Memory usage for large datasets', () => {
      if (typeof process !== 'undefined' && process.memoryUsage) {
        const initialMemory = process.memoryUsage().heapUsed;
        
        // Create large dataset
        const largeData = generateMockIncidents(10000);
        
        const memoryAfterData = process.memoryUsage().heapUsed;
        const memoryUsed = (memoryAfterData - initialMemory) / 1024 / 1024; // Convert to MB
        
        console.log(`Memory used for 10000 incidents: ${memoryUsed.toFixed(2)} MB`);
        
        // Should use less than 50MB for 10000 incidents
        expect(memoryUsed).toBeLessThan(50);
        
        // Clean up
        largeData.length = 0;
      }
    });
  });
});

// Helper function to generate mock incident data
function generateMockIncidents(count) {
  const statuses = ['Rupture', 'Tension', 'Disponible', 'Arret'];
  const incidents = [];
  
  for (let i = 0; i < count; i++) {
    const startDate = new Date(2023, Math.floor(Math.random() * 12), Math.floor(Math.random() * 28) + 1);
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + Math.floor(Math.random() * 180));
    
    incidents.push({
      product: `Product_${i}`,
      accented_product: `Product_${i}`,
      product_id: i,
      status: statuses[Math.floor(Math.random() * statuses.length)],
      start_date: startDate,
      end_date: endDate,
      calculated_end_date: endDate,
      cis_codes: Array(Math.floor(Math.random() * 5) + 1).fill(null).map((_, j) => `CIS${i}_${j}`),
      molecule: `Molecule_${Math.floor(i / 10)}`,
      atc_code: `A0${Math.floor(i / 100)}`,
    });
  }
  
  return incidents;
}

// Performance benchmarks configuration
export const performanceBenchmarks = {
  database: {
    connectionPool: { maxDuration: 500, target: 200 },
    querySimple: { maxDuration: 50, target: 20 },
    queryComplex: { maxDuration: 200, target: 100 },
  },
  api: {
    incidents: { maxDuration: 200, target: 100 },
    config: { maxDuration: 50, target: 20 },
    search: { maxDuration: 150, target: 75 },
  },
  frontend: {
    chartRender: { maxDuration: 100, target: 50 },
    tableRender: { maxDuration: 150, target: 75 },
    dataProcessing: { maxDuration: 50, target: 25 },
  },
  memory: {
    smallDataset: { maxMB: 10, target: 5 },
    mediumDataset: { maxMB: 25, target: 15 },
    largeDataset: { maxMB: 50, target: 30 },
  },
};