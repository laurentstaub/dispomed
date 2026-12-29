import { dataManager } from '../../../public/js/01_store_data.js';
import { fetchTableChartData } from '../../../public/js/00_fetch_data.js';

// Mock dependencies
jest.mock('../../../public/js/01_store_data.js', () => ({
  dataManager: {
    getDateReport: jest.fn().mockReturnValue(null),
    getVaccinesOnly: jest.fn().mockReturnValue(false),
    getEssentialsOnly: jest.fn().mockReturnValue(false),
    getMoleculeClassMap: jest.fn().mockReturnValue([]),
    setMoleculeClassMap: jest.fn(),
    setDateReport: jest.fn(),
    setStartDate: jest.fn(),
    setEndDate: jest.fn(),
    setProducts: jest.fn(),
    setAccentedProducts: jest.fn(),
  }
}));

describe('Fetch Table Chart Data', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch.mockReset();
  });

  test('requests incidents directly with encoded search and active filters', async () => {
    dataManager.getVaccinesOnly.mockReturnValueOnce(true);
    dataManager.getEssentialsOnly.mockReturnValueOnce(true);
    global.fetch.mockResolvedValueOnce({ ok: true, json: async () => [] });

    await fetchTableChartData(24, 'A & B', 'ATC1', 'M1');

    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, query] = fetch.mock.calls[0][0].split('?');
    expect(path).toBe('/api/incidents');
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
      monthsToShow: '24', product: 'A & B', atcClass: 'ATC1', molecule: 'M1',
      vaccinesOnly: 'true', essentialsOnly: 'true',
    });
  });

  test('processes the dates, products and molecule map on initial load', async () => {
    const testData = [
      {
        product: 'Product 1',
        molecule_id: 'M1',
        molecule: 'Molecule 1',
        atc_code: 'ATC1',
        status: 'Rupture',
        start_date: '2023-01-01',
        end_date: null,
        calculated_end_date: '2023-12-31',
        mise_a_jour_date: '2023-01-15',
        date_dernier_rapport: '2023-12-31'
      },
      {
        product: 'Product 2',
        molecule_id: 'M2',
        molecule: 'Molecule 2',
        atc_code: 'ATC1',
        status: 'Tension',
        start_date: '2023-02-01',
        end_date: '2023-03-01',
        calculated_end_date: '2023-03-01',
        mise_a_jour_date: '2023-02-15',
        date_dernier_rapport: '2023-12-31'
      }
    ];
    global.fetch.mockResolvedValueOnce({ ok: true, json: async () => testData });

    const result = await fetchTableChartData();

    expect(fetch).toHaveBeenCalledWith('/api/incidents?monthsToShow=12&product=&atcClass=');
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      product: 'Product 1', molecule: 'Molecule 1', start_date: new Date(2023, 0, 1),
      calculated_end_date: new Date(2023, 11, 31), end_date: null,
    });
    expect(dataManager.setDateReport).toHaveBeenCalledWith(new Date(2023, 11, 31).getTime());
    expect(dataManager.setStartDate).toHaveBeenCalledWith(new Date(2023, 0, 1));
    expect(dataManager.setEndDate).toHaveBeenCalledWith(new Date(2024, 0, 1));
    expect(dataManager.setProducts).toHaveBeenCalledWith(result);
    expect(dataManager.setAccentedProducts).toHaveBeenCalledWith(result);
    expect(dataManager.setMoleculeClassMap).toHaveBeenCalledWith([
      { moleculeId: 'M1', moleculeName: 'Molecule 1', atcClass: 'ATC1' },
      { moleculeId: 'M2', moleculeName: 'Molecule 2', atcClass: 'ATC1' },
    ]);
  });

  test('rejects HTTP errors without replacing the displayed data', async () => {
    global.fetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => [] });
    await expect(fetchTableChartData()).rejects.toThrow('HTTP error! status: 500');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(dataManager.setProducts).not.toHaveBeenCalled();
    expect(dataManager.setDateReport).not.toHaveBeenCalled();
  });
});
