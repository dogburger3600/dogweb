'use strict';

const IMAGE_UPLOAD_MAX_DIMENSION = 1280;
const IMAGE_UPLOAD_TARGET_BYTES = 700 * 1024;
const IMAGE_UPLOAD_CACHE_SECONDS = '31536000';
const OPTIMIZED_IMAGE_FOLDER = 'optimized-v1';
const IMAGE_MIGRATION_MAX_SOURCE_BYTES = 20 * 1024 * 1024;

function loadImageForOptimization(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, objectUrl });
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Não foi possível processar esta imagem. Escolha outro arquivo.'));
    };
    image.src = objectUrl;
  });
}

function exportCanvasAsWebp(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) reject(new Error('O navegador não conseguiu otimizar a imagem.'));
      else resolve(blob);
    }, 'image/webp', quality);
  });
}

async function optimizeImageForUpload(file) {
  if (!(file instanceof Blob) || !String(file.type || '').startsWith('image/')) {
    throw new Error('Escolha um arquivo de imagem válido.');
  }

  const { image, objectUrl } = await loadImageForOptimization(file);
  try {
    const sourceWidth = image.naturalWidth;
    const sourceHeight = image.naturalHeight;
    if (!sourceWidth || !sourceHeight) throw new Error('A imagem selecionada está vazia ou danificada.');

    const scale = Math.min(1, IMAGE_UPLOAD_MAX_DIMENSION / Math.max(sourceWidth, sourceHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const context = canvas.getContext('2d', { alpha:true });
    if (!context) throw new Error('O navegador não conseguiu preparar a imagem.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    let optimizedBlob;
    for (const quality of [0.82, 0.72, 0.62]) {
      optimizedBlob = await exportCanvasAsWebp(canvas, quality);
      if (optimizedBlob.size <= IMAGE_UPLOAD_TARGET_BYTES) break;
    }

    const originalAlreadySmaller = scale === 1 && file.size <= optimizedBlob.size;
    if (originalAlreadySmaller) return file;
    const originalName = String(file.name || 'imagem').replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'imagem';
    return new File([optimizedBlob], `${originalName}.webp`, { type:'image/webp', lastModified:Date.now() });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function productImageStoragePath(value) {
  try {
    const url = new URL(String(value || ''));
    const expectedOrigin = new URL(SUPABASE_URL).origin;
    const prefix = '/storage/v1/object/public/product-images/';
    if (url.origin !== expectedOrigin || !url.pathname.startsWith(prefix)) return null;
    const encodedPath = url.pathname.slice(prefix.length);
    return encodedPath ? decodeURIComponent(encodedPath) : null;
  } catch {
    return null;
  }
}

function imageMimeType(path, responseType) {
  if (String(responseType || '').startsWith('image/')) return responseType;
  const extension = String(path || '').split('.').pop().toLowerCase();
  return ({ jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp', gif:'image/gif' })[extension] || '';
}

async function uploadOptimizedImage(file) {
  const optimizedFile = await optimizeImageForUpload(file);
  const extension = optimizedFile.name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'webp';
  const path = `${OPTIMIZED_IMAGE_FOLDER}/${Date.now()}-${crypto.randomUUID()}.${extension}`;
  const { error } = await DB.storage.from('product-images').upload(path, optimizedFile, { cacheControl:IMAGE_UPLOAD_CACHE_SECONDS, upsert:false, contentType:optimizedFile.type });
  if (error) throw error;
  const { data } = DB.storage.from('product-images').getPublicUrl(path);
  return { publicUrl:data.publicUrl, path, originalBytes:file.size, uploadedBytes:optimizedFile.size };
}

const Store = {
  async getProducts() {
    const { data, error } = await DB.from('products').select('id, name, description, ingredients, pastel_size, pastel_flavors, price, category, image_url, stock, min_stock, active, created_at').eq('active', true).order('name');
    if (error) throw error;
    return data.map(p => ({ id:p.id, name:p.name, desc:p.description, ingredients:Array.isArray(p.ingredients) ? [...new Set(p.ingredients.map(String).map(value => value.trim()).filter(Boolean))].slice(0,30) : [], pastelSize:p.pastel_size || null, pastelFlavors:Array.isArray(p.pastel_flavors) ? [...new Set(p.pastel_flavors.map(String).map(value => value.trim()).filter(Boolean))].slice(0,20) : [], price:Number(p.price), category:p.category, img:p.image_url, stock:p.stock, minStock:p.min_stock }));
  },
  async getAddons() {
    const { data, error } = await DB.from('menu_addons').select('id, name, price').eq('active', true).order('name');
    if (error) throw error;
    return data.map(addon => ({ id:Number(addon.id), name:addon.name, price:Number(addon.price) }));
  },
  async getAllProducts() {
    const { data, error } = await DB.rpc('get_admin_products');
    if (error) throw error;
    return data.map(p => ({ id:p.id, name:p.name, desc:p.description, ingredients:Array.isArray(p.ingredients) ? [...new Set(p.ingredients.map(String).map(value => value.trim()).filter(Boolean))].slice(0,30) : [], pastelSize:p.pastel_size || null, pastelFlavors:Array.isArray(p.pastel_flavors) ? [...new Set(p.pastel_flavors.map(String).map(value => value.trim()).filter(Boolean))].slice(0,20) : [], price:Number(p.price), cost:Number(p.cost), category:p.category, img:p.image_url, stock:p.stock, minStock:p.min_stock, active:p.active }));
  },
  async addProduct(product) {
    const { error } = await DB.from('products').insert({ name:product.name, description:product.desc, ingredients:product.ingredients, pastel_size:product.pastelSize, pastel_flavors:product.pastelFlavors, price:product.price, cost:product.cost, category:product.category, image_url:product.img, stock:product.stock, min_stock:product.minStock, active:true });
    if (error) throw error;
  },
  async updateProduct(id, product) {
    const { error } = await DB.from('products').update({ name:product.name, description:product.desc, ingredients:product.ingredients, pastel_size:product.pastelSize, pastel_flavors:product.pastelFlavors, price:product.price, cost:product.cost, category:product.category, image_url:product.img }).eq('id', id);
    if (error) throw error;
  },
  async setProductActive(id, active) {
    const { data, error } = await DB.from('products').update({ active }).eq('id', id).select('id, active').single();
    if (error) throw error;
    if (!data || data.active !== active) throw new Error('O servidor não confirmou a alteração do produto.');
    return data;
  },
  async uploadProductImage(file) {
    return (await uploadOptimizedImage(file)).publicUrl;
  },
  async optimizeExistingImages(onProgress) {
    const products = await Store.getAllProducts();
    const { data:canManagePopup, error:popupCapabilityError } = await DB.rpc('has_capability', { p_capability:'manage_popup' });
    const popup = !popupCapabilityError && canManagePopup === true
      ? await Store.getPopupSettings().catch(() => null)
      : null;
    const targets = products.filter(product => product.img).map(product => ({ type:'product', id:product.id, label:product.name, url:product.img }));
    if (popup?.image_url) targets.push({ type:'popup', id:popup.id, label:'Pop-up inicial', url:popup.image_url });

    const summary = { total:targets.length, processed:0, optimized:0, skipped:0, failed:0, originalBytes:0, optimizedBytes:0, backups:0, failures:[] };
    const report = (target, status, detail = '') => {
      summary.processed += 1;
      try { onProgress?.({ ...summary, current:target.label, status, detail }); }
      catch { /* O progresso visual nunca deve interromper a migração. */ }
    };

    for (const target of targets) {
      const oldPath = productImageStoragePath(target.url);
      if (!oldPath) {
        summary.skipped += 1;
        report(target, 'skipped', 'Imagem externa ou fora do Storage do projeto');
        continue;
      }
      if (oldPath.startsWith(`${OPTIMIZED_IMAGE_FOLDER}/`)) {
        summary.skipped += 1;
        report(target, 'skipped', 'Já otimizada');
        continue;
      }

      let uploaded = null;
      try {
        const response = await fetch(target.url, { cache:'no-store', credentials:'omit' });
        if (!response.ok) throw new Error(`não foi possível baixar a imagem (${response.status})`);
        const declaredLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > IMAGE_MIGRATION_MAX_SOURCE_BYTES) throw new Error('imagem maior que 20 MB');
        const sourceBlob = await response.blob();
        if (!sourceBlob.size || sourceBlob.size > IMAGE_MIGRATION_MAX_SOURCE_BYTES) throw new Error('imagem vazia ou maior que 20 MB');
        const mimeType = imageMimeType(oldPath, sourceBlob.type);
        if (!mimeType) throw new Error('formato de imagem não reconhecido');
        const fileName = oldPath.split('/').pop() || `imagem-${target.id}`;
        const sourceFile = new File([sourceBlob], fileName, { type:mimeType, lastModified:Date.now() });
        uploaded = await uploadOptimizedImage(sourceFile);

        const updateResult = target.type === 'product'
          ? await DB.from('products').update({ image_url:uploaded.publicUrl }).eq('id', target.id).select('id, image_url').single()
          : await DB.from('site_popup').update({ image_url:uploaded.publicUrl }).eq('id', target.id).select('id, image_url').single();
        if (updateResult.error || updateResult.data?.image_url !== uploaded.publicUrl) {
          throw updateResult.error || new Error('o banco não confirmou a nova imagem');
        }

        summary.optimized += 1;
        summary.backups += 1;
        summary.originalBytes += uploaded.originalBytes;
        summary.optimizedBytes += uploaded.uploadedBytes;
        report(target, 'optimized');
      } catch (error) {
        if (uploaded?.path) await DB.storage.from('product-images').remove([uploaded.path]).catch(() => {});
        summary.failed += 1;
        summary.failures.push({ label:target.label, message:error?.message || 'Falha desconhecida' });
        report(target, 'failed', error?.message || 'Falha desconhecida');
      }
    }
    return summary;
  },
  async getActivePopup() {
    const { data, error } = await DB.from('site_popup').select('*').eq('id', 1).maybeSingle();
    if (error) throw error;
    if (!data?.active) return null;
    const now = Date.now();
    const startsAt = data.starts_at ? Date.parse(data.starts_at) : null;
    const endsAt = data.ends_at ? Date.parse(data.ends_at) : null;
    if ((data.starts_at && !Number.isFinite(startsAt)) || (data.ends_at && !Number.isFinite(endsAt))) return null;
    if (startsAt !== null && now < startsAt) return null;
    if (endsAt !== null && now > endsAt) return null;
    return data;
  },
  async getPopupSettings() {
    const { data, error } = await DB.from('site_popup').select('*').eq('id', 1).maybeSingle();
    if (error) throw error;
    return data;
  },
  async savePopup(popup) {
    const payload = { id:1, title:popup.title, message:popup.message, image_url:popup.imageUrl, button_text:popup.buttonText, button_url:popup.buttonUrl, active:popup.active, starts_at:popup.startsAt, ends_at:popup.endsAt, updated_at:new Date().toISOString() };
    const { data, error } = await DB.from('site_popup').upsert(payload, { onConflict:'id' }).select('*').single();
    if (error) throw error;
    if (!data || data.active !== popup.active) throw new Error('O servidor não confirmou o estado de publicação do pop-up.');
    return data;
  },
  async getOrders() {
    const { data, error } = await DB.from('orders').select('id, customer_id, customer_name, note, status, created_at, delivery_address, payment_method, change_for, fulfillment_method, subtotal, delivery_fee, total, eta_min, eta_max, order_items(product_id, product_name, quantity, unit_price, removed_ingredients, selected_addons, selected_pastel_flavor, selected_pastel_ingredients)').order('created_at', { ascending:false });
    if (error) throw error;
    const customerIds = [...new Set(data.map(o => o.customer_id).filter(Boolean))];
    const [{ data:cancellations, error:cancellationsError }, { data:history, error:historyError }, costsResult, flagsResult, profilesResult] = await Promise.all([
      DB.from('order_cancellations').select('order_id, reason, created_at'),
      DB.from('order_status_history').select('order_id, from_status, to_status, changed_by, note, created_at').order('created_at', { ascending:true }),
      DB.rpc('get_admin_order_costs'),
      DB.rpc('get_operational_cancellation_flags'),
      customerIds.length ? DB.from('profiles').select('id, phone').in('id', customerIds) : Promise.resolve({ data:[], error:null }),
    ]);
    let visibleCancellations = cancellations || [];
    if (cancellationsError) {
      if (flagsResult.error) throw cancellationsError;
      visibleCancellations = (flagsResult.data || []).map(item => ({ order_id:item.order_id, reason:null, created_at:null }));
    }
    const knownCancellationIds = new Set(visibleCancellations.map(item => item.order_id));
    (flagsResult.data || []).forEach(item => {
      if (!knownCancellationIds.has(item.order_id)) visibleCancellations.push({ order_id:item.order_id, reason:null, created_at:null });
    });
    if (historyError) throw historyError;
    const phonesByCustomer = new Map((profilesResult?.data || []).map(p => [p.id, p.phone]));
    const costsByItem = new Map((costsResult.data || []).map(item => [`${item.order_id}:${item.product_id}`, item.unit_cost === null ? null : Number(item.unit_cost)]));
    const cancellationsByOrder = new Map(visibleCancellations.map(item => [item.order_id, item]));
    const historyByOrder = new Map();
    history.forEach(item => {
      if (!historyByOrder.has(item.order_id)) historyByOrder.set(item.order_id, []);
      historyByOrder.get(item.order_id).push(item);
    });
    return data.map(o => {
      const rawPhone = o.delivery_address?.phone || o.delivery_address?.whatsapp || phonesByCustomer.get(o.customer_id) || '';
      const customerPhone = typeof window.PhoneBR?.format === 'function' && rawPhone ? (window.PhoneBR.format(rawPhone) || rawPhone) : rawPhone;
      return { id:`PED-${String(o.id).padStart(3,'0')}`, databaseId:o.id, customerId:o.customer_id, customerName:o.customer_name, customerPhone, note:o.note, status:o.status, createdAt:new Date(o.created_at).getTime(), address:o.delivery_address, paymentMethod:o.payment_method, changeFor:o.change_for === null ? null : Number(o.change_for), fulfillmentMethod:o.fulfillment_method, subtotal:o.subtotal === null ? null : Number(o.subtotal), deliveryFee:o.delivery_fee === null ? null : Number(o.delivery_fee), total:o.total === null ? null : Number(o.total), etaMin:o.eta_min === null ? null : Number(o.eta_min), etaMax:o.eta_max === null ? null : Number(o.eta_max), cancellation:cancellationsByOrder.get(o.id) || null, history:historyByOrder.get(o.id) || [], items:o.order_items.map(i => ({ pid:i.product_id, productName:i.product_name, qty:i.quantity, unitPrice:Number(i.unit_price), unitCost:costsByItem.get(`${o.id}:${i.product_id}`) ?? null, removedIngredients:i.removed_ingredients || '', selectedAddons:Array.isArray(i.selected_addons) ? i.selected_addons.map(addon => ({ id:Number(addon.id), name:String(addon.name || ''), price:Number(addon.price) || 0 })) : [], selectedPastelFlavor:i.selected_pastel_flavor || '', selectedPastelIngredients:Array.isArray(i.selected_pastel_ingredients) ? i.selected_pastel_ingredients.map(String) : [] })) };
    });
  },
  async getExpenses() {
    const { data, error } = await DB.from('expenses').select('*').order('created_at', { ascending:false });
    if (error) throw error;
    return data.map(e => ({ id:e.id, description:e.description, amount:Number(e.amount), category:e.category, date:new Date(e.created_at).getTime() }));
  },
  async getManagerReport(startDate, endDate) {
    const { data, error } = await DB.rpc('get_manager_report', { p_start_date:startDate, p_end_date:endDate });
    if (error) throw error;
    if (!data || typeof data !== 'object' || !data.summary || !Array.isArray(data.orders) || !data.coverage) {
      throw new Error('Resposta inválida do servidor ao carregar os relatórios.');
    }
    return data;
  },
  async getStoreSettings() {
    const { data, error } = await DB.rpc('get_store_settings');
    if (error) throw error;
    return data;
  },
  async updateStoreSettings(settings) {
    const { data, error } = await DB.rpc('update_store_settings', { p_settings:settings });
    if (error) throw error;
    return data;
  },
  async placeOrder(customerName, note, items, paymentMethod, changeFor, fulfillmentMethod) {
    const { data, error } = await DB.rpc('place_order_with_addons', { p_customer_name:customerName, p_note:note, p_items:items.map(i => ({ product_id:i.product.id, quantity:i.qty, removed_ingredients:i.product.category === 'lanches' ? (i.removedIngredients || '') : '', selected_addon_ids:i.product.category === 'lanches' ? (i.selectedAddonIds || []) : [], selected_pastel_flavor:i.product.category === 'pasteis' ? (i.selectedPastelFlavor || '') : '', selected_pastel_ingredients:i.product.category === 'pasteis' ? (i.selectedPastelIngredients || []) : [] })), p_payment_method:paymentMethod, p_change_for:changeFor, p_fulfillment_method:fulfillmentMethod });
    if (error) throw error;
    const orderId = Number(data?.order_id);
    const numbers = ['subtotal', 'delivery_fee', 'total'];
    if (!Number.isInteger(orderId) || orderId <= 0 || !['delivery', 'pickup'].includes(data?.fulfillment_method)
      || !numbers.every(key => Number.isFinite(Number(data?.[key])))
      || !Number.isInteger(Number(data?.eta_min)) || !Number.isInteger(Number(data?.eta_max))) {
      throw new Error('Resposta inválida do servidor ao criar o pedido.');
    }
    return { order_id:orderId, order_code:`PED-${String(orderId).padStart(3,'0')}`, fulfillment_method:data.fulfillment_method,
      subtotal:Number(data.subtotal), delivery_fee:Number(data.delivery_fee), total:Number(data.total), eta_min:Number(data.eta_min), eta_max:Number(data.eta_max) };
  },
  async getLoyaltyReward() {
    const { data, error } = await DB.rpc('get_my_loyalty_reward');
    if (error) throw error;
    return data;
  },
  async redeemXEggReward() {
    const { data, error } = await DB.rpc('redeem_x_egg_reward');
    if (error) throw error;
    if (!Number.isInteger(Number(data?.order_id)) || Number(data?.points_spent) !== 20 || !Number.isInteger(Number(data?.points_balance))) {
      throw new Error('O servidor não confirmou o resgate corretamente.');
    }
    return data;
  },
  async getStockMovements(limit = 20) {
    const { data, error } = await DB.from('product_stock_movements').select('id, product_id, quantity_delta, resulting_stock, reason, order_id, note, created_at').order('created_at', { ascending:false }).limit(limit);
    if (error) throw error;
    return data;
  },
  async restockSnackProduct(id, quantity, operationId, note = null) {
    const { data, error } = await DB.rpc('restock_snack_product', { p_product_id:id, p_quantity:quantity, p_operation_id:operationId, p_note:note });
    if (error) throw error;
    return data;
  },
  async removeSnackProductStock(id, quantity, operationId, note = null) {
    const { data, error } = await DB.rpc('remove_snack_product_stock', { p_product_id:id, p_quantity:quantity, p_operation_id:operationId, p_note:note });
    if (error) throw error;
    return data;
  },
  async setSnackMinStock(id, minStock) {
    const { data, error } = await DB.rpc('set_snack_min_stock', { p_product_id:id, p_min_stock:minStock });
    if (error) throw error;
    return data;
  },
  async updateOrderStatus(id, status) {
    const { data, error } = await DB.rpc('transition_order_status', { p_order_id:id, p_to_status:status });
    if (error) throw error;
    return data;
  },
  async cancelOrder(id, reason) {
    const { data, error } = await DB.rpc('cancel_order', { p_order_id:id, p_reason:reason });
    if (error) throw error;
    return data;
  },
  async addExpense(expense) {
    const { error } = await DB.from('expenses').insert({ description:expense.description, amount:expense.amount, category:expense.category });
    if (error) throw error;
  },
  async signUp({ name, phone, email, password, address, captchaToken }) {
    const canonicalPhone = window.PhoneBR.normalizeMobile(phone);
    if (!canonicalPhone) {
      const phoneError = new Error('Telefone inválido.');
      phoneError.code = 'invalid_phone';
      throw phoneError;
    }
    const { data, error } = await DB.auth.signUp({ email, password, options:{ captchaToken, data:{ name, phone:canonicalPhone, consent:true, street:address.street, address_number:address.number, address_complement:address.complement, neighborhood:address.neighborhood } } });
    if (error) throw error;
    if (!data?.user) {
      const signupError = new Error('O servidor não confirmou a criação da conta.');
      signupError.code = 'signup_unavailable';
      throw signupError;
    }
    if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      const signupError = new Error('A identidade informada não foi criada.');
      signupError.code = 'signup_unavailable';
      throw signupError;
    }
    return data;
  },
};

const CATEGORIES = [
  { key:'todos', label:'Todos', emoji:'✨' }, { key:'lanches', label:'Lanches', emoji:'🍔' },
  { key:'pasteis', label:'Pastéis', emoji:'🥟' },
  { key:'combos', label:'Combos', emoji:'🍟' }, { key:'sucos', label:'Sucos', emoji:'🍊' },
  { key:'refrigerantes', label:'Refrigerantes', emoji:'🥤' }, { key:'sobremesas', label:'Sobremesas', emoji:'🍨' },
];
const CAT_MAP = { lanches:{label:'Lanches',emoji:'🍔'}, pasteis:{label:'Pastéis',emoji:'🥟'}, combos:{label:'Combos',emoji:'🍟'}, sucos:{label:'Sucos',emoji:'🍊'}, refrigerantes:{label:'Refrigerantes',emoji:'🥤'}, sobremesas:{label:'Sobremesas',emoji:'🍨'} };
const STATUS_META = { pendente:{label:'Pendente',color:'#D97706',bg:'#FEF3C7'}, preparando:{label:'Preparando',color:'#2563EB',bg:'#DBEAFE'}, pronto:{label:'Pronto',color:'#16A34A',bg:'#DCFCE7'}, entregue:{label:'Entregue',color:'#78716C',bg:'#F5F5F4'} };
const NEXT_STATUS = { pendente:'preparando', preparando:'pronto', pronto:'entregue' };
const PAYMENT_LABELS = { pix:'Pix', credito:'Crédito', debito:'Débito', dinheiro:'Dinheiro', fidelidade:'Pontos de fidelidade' };
const EXPENSE_LABELS = { insumos:'Insumos', funcionarios:'Funcionários', aluguel:'Aluguel', outros:'Outros' };

function fmt(n) { return Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits:2, maximumFractionDigits:2 }); }
function timeSince(ts) { const mins=Math.floor((Date.now()-ts)/60000); if(mins<1)return'agora'; if(mins<60)return`${mins}min atrás`; const hrs=Math.floor(mins/60); if(hrs<24)return`${hrs}h atrás`; return`${Math.floor(hrs/24)}d atrás`; }
