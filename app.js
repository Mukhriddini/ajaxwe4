'use strict';

const API_URL = 'https://dummyjson.com';
const PAGE_SIZE = 10;
const SEARCH_DELAY = 400;
const TRANSLATE_URL = 'https://api.mymemory.translated.net/get';
// Официальный курс ЦБ РФ на 01.12.2026: рублей за 1 доллар
const USD_TO_RUB = 82.3692;
// Косметика в каталоге не показывается
const HIDDEN_CATEGORIES = ['beauty', 'fragrances', 'skin-care'];
const FAVORITES_KEY = 'catalog_favorites';
const LOCAL_PRODUCTS_KEY = 'catalog_local_products';

const elements = {
  list: document.querySelector('#product-list'),
  loading: document.querySelector('#loading'),
  empty: document.querySelector('#empty'),
  counter: document.querySelector('#counter'),
  favoritesCount: document.querySelector('#favorites-count'),
  loadError: document.querySelector('#load-error'),
  loadErrorText: document.querySelector('#load-error-text'),
  retry: document.querySelector('#retry'),
  loadMore: document.querySelector('#load-more'),
  searchForm: document.querySelector('#search-form'),
  search: document.querySelector('#search'),
  categoryFilter: document.querySelector('#category-filter'),
  sort: document.querySelector('#sort'),
  onlyFavorites: document.querySelector('#only-favorites'),
  reset: document.querySelector('#reset'),
  categoriesError: document.querySelector('#categories-error'),
  categoriesRetry: document.querySelector('#categories-retry'),
  addForm: document.querySelector('#add-form'),
  addButton: document.querySelector('#add-button'),
  addError: document.querySelector('#add-error'),
  addSuccess: document.querySelector('#add-success'),
};

const state = {
  products: [],       // товары, полученные с сервера для текущего режима
  localProducts: [],  // товары, добавленные пользователем
  favorites: [],      // избранные товары (объекты целиком)
  query: '',
  category: '',
  sort: '',
  onlyFavorites: false,
  skip: 0,            // сколько товаров сервера уже просмотрено
  total: 0,
  isLoading: false,
  errorText: '',
  requestId: 0,       // номер последнего запроса, чтобы игнорировать устаревшие ответы
};

let searchTimer = null;

/* ========== Работа с API ========== */

async function request(path, options) {
  const response = await fetch(`${API_URL}${path}`, options);

  if (!response.ok) {
    throw new Error(`Ошибка сервера: ${response.status}`);
  }

  return response.json();
}

function isAllowedCategory(category) {
  return !HIDDEN_CATEGORIES.includes(category);
}

// Берёт страницы по порядку, пока не наберётся 10 подходящих товаров
async function fetchProductsPage(skip) {
  const products = [];
  let nextSkip = skip;
  let total = 0;

  do {
    const data = await request(`/products?limit=${PAGE_SIZE}&skip=${nextSkip}`);
    total = data.total;

    if (data.products.length === 0) {
      break;
    }

    for (const product of data.products) {
      if (products.length === PAGE_SIZE) {
        break;
      }

      nextSkip += 1;

      if (isAllowedCategory(product.category)) {
        products.push(product);
      }
    }
  } while (products.length < PAGE_SIZE && nextSkip < total);

  return { products, total, nextSkip };
}

async function searchProducts(query) {
  // limit=0 в DummyJSON означает «вернуть все найденные»
  const data = await request(`/products/search?q=${encodeURIComponent(query)}&limit=0`);
  return { products: data.products.filter((product) => isAllowedCategory(product.category)) };
}

function fetchProducts(skip) {
  if (state.query) {
    return searchProducts(state.query);
  }

  if (state.category) {
    return request(`/products/category/${encodeURIComponent(state.category)}?limit=0`);
  }

  return fetchProductsPage(skip);
}

async function fetchCategories() {
  const categories = await request('/products/category-list');
  return categories.filter(isAllowedCategory);
}

function fetchProductById(id) {
  return request(`/products/${id}`);
}

async function createProduct(product) {
  const response = await fetch(`${API_URL}/products/add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(product),
  });

  if (!response.ok || response.status !== 201) {
    throw new Error(`Ошибка сервера: ${response.status}`);
  }

  return response.json();
}

// Описания в DummyJSON на английском, переводим их через бесплатный API MyMemory
async function translateToRussian(text) {
  const params = new URLSearchParams({ q: text, langpair: 'en|ru' });
  const response = await fetch(`${TRANSLATE_URL}?${params}`);

  if (!response.ok) {
    throw new Error(`Ошибка перевода: ${response.status}`);
  }

  const data = await response.json();

  // При превышении лимита код ошибки приходит внутри ответа
  if (Number(data.responseStatus) !== 200) {
    throw new Error(`Ошибка перевода: ${data.responseStatus}`);
  }

  return data.responseData.translatedText;
}

/* ========== localStorage ========== */

function readStorage(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data) ? data : [];
  } catch (error) {
    console.error('Не удалось прочитать localStorage', error);
    return [];
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error('Не удалось записать в localStorage', error);
  }
}

function isFavorite(id) {
  return state.favorites.some((product) => product.id === id);
}

function toggleFavorite(product) {
  if (isFavorite(product.id)) {
    state.favorites = state.favorites.filter((item) => item.id !== product.id);
  } else {
    state.favorites.push(product);
  }

  writeStorage(FAVORITES_KEY, state.favorites);
}

function saveLocalProduct(product) {
  state.localProducts.unshift(product);
  writeStorage(LOCAL_PRODUCTS_KEY, state.localProducts);
}

/* ========== Выборка и сортировка ========== */

function matchesFilters(product) {
  if (!isAllowedCategory(product.category)) {
    return false;
  }

  if (state.query) {
    return product.title.toLowerCase().includes(state.query.toLowerCase());
  }

  if (state.category) {
    return product.category === state.category;
  }

  return true;
}

// Цены DummyJSON в долларах, а пользователь вводит цену сразу в рублях
function getPriceInRubles(product) {
  return product.isLocal ? product.price : product.price * USD_TO_RUB;
}

function getSortValue(product, field) {
  return field === 'price' ? getPriceInRubles(product) : product[field];
}

function sortProducts(products) {
  if (!state.sort) {
    return products;
  }

  const [field, direction] = state.sort.split('-');
  const sign = direction === 'asc' ? 1 : -1;

  return [...products].sort((a, b) => {
    const first = getSortValue(a, field);
    const second = getSortValue(b, field);

    // Товары без значения (например, без рейтинга) всегда в конце
    if (first === undefined || second === undefined) {
      return (first === undefined) - (second === undefined);
    }

    return (first - second) * sign;
  });
}

function getVisibleProducts() {
  const source = state.onlyFavorites
    ? state.favorites.filter(matchesFilters)
    : [...state.localProducts.filter(matchesFilters), ...state.products];

  return sortProducts(source);
}

function findProduct(id) {
  const all = [...state.localProducts, ...state.products, ...state.favorites];
  return all.find((product) => product.id === id);
}

/* ========== Отрисовка ========== */

function createElement(tag, className, text) {
  const element = document.createElement(tag);

  if (className) {
    element.className = className;
  }

  if (text !== undefined) {
    element.textContent = text;
  }

  return element;
}

const priceFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
});

function formatPrice(product) {
  return priceFormatter.format(getPriceInRubles(product));
}

function formatRating(rating) {
  return typeof rating === 'number' ? String(rating) : '—';
}

function createImage(product) {
  if (!product.thumbnail) {
    return createElement('div', 'placeholder', 'Нет фото');
  }

  const image = createElement('img');
  image.src = product.thumbnail;
  image.alt = product.title;
  image.loading = 'lazy';
  return image;
}

function createFavoriteButton(product) {
  const active = isFavorite(product.id);
  const button = createElement('button', 'favorite-button', active ? '★ В избранном' : 'В избранное');
  button.type = 'button';
  button.dataset.action = 'favorite';
  button.classList.toggle('active', active);
  return button;
}

function createProductCard(product) {
  const card = createElement('article', 'card');
  card.dataset.id = product.id;
  card.tabIndex = 0; // чтобы карточку можно было выбрать клавишей Tab

  const info = createElement('div', 'card-info');
  info.append(
    createElement('span', 'card-price', formatPrice(product)),
    createElement('span', 'card-rating', `★ ${formatRating(product.rating)}`),
  );

  card.append(
    createImage(product),
    createElement('span', 'card-category', product.category),
    createElement('h3', '', product.title),
    info,
    createFavoriteButton(product),
  );

  return card;
}

function renderProducts() {
  const products = getVisibleProducts();
  elements.list.replaceChildren(...products.map(createProductCard));
  renderStatus(products.length);
}

function renderStatus(visibleCount) {
  const isPaged = !state.query && !state.category && !state.onlyFavorites;
  const hasMore = state.skip < state.total;

  elements.loading.hidden = !state.isLoading;
  elements.loadError.hidden = !state.errorText;
  elements.loadErrorText.textContent = state.errorText;
  elements.empty.hidden = visibleCount > 0 || state.isLoading || Boolean(state.errorText);
  elements.loadMore.hidden = !isPaged || !hasMore || Boolean(state.errorText);
  elements.loadMore.disabled = state.isLoading;
  elements.favoritesCount.textContent = state.favorites
    .filter((product) => isAllowedCategory(product.category)).length;
  elements.counter.textContent = visibleCount > 0 ? `Показано товаров: ${visibleCount}` : '';
}

function renderCategories(categories) {
  [elements.categoryFilter, elements.addForm.elements.category].forEach((select) => {
    // Первый пункт («Все» / «Выберите категорию») оставляем
    select.length = 1;

    categories.forEach((category) => {
      const option = createElement('option', '', category);
      option.value = category;
      select.append(option);
    });
  });
}

/* ========== Загрузка данных ========== */

// append = true — дописать следующую страницу, false — загрузить список заново
async function loadProducts({ append = false } = {}) {
  const requestId = ++state.requestId;

  if (!append) {
    state.products = [];
    state.skip = 0;
    state.total = 0;
  }

  state.isLoading = true;
  state.errorText = '';
  renderProducts();

  try {
    const data = await fetchProducts(state.skip);

    if (requestId !== state.requestId) {
      return;
    }

    state.products = [...state.products, ...data.products];
    state.skip = data.nextSkip ?? 0;
    state.total = data.total ?? 0;
  } catch (error) {
    if (requestId !== state.requestId) {
      return;
    }

    console.error(error);
    state.errorText = `Не удалось загрузить товары. ${error.message}`;
  }

  state.isLoading = false;
  renderProducts();
}

async function loadCategories() {
  elements.categoriesError.hidden = true;

  try {
    renderCategories(await fetchCategories());
  } catch (error) {
    console.error(error);
    elements.categoriesError.hidden = false;
  }
}

/* ========== Модальное окно ========== */

function openModal() {
  const overlay = createElement('div', 'overlay');
  const modal = createElement('div', 'modal');
  const closeButton = createElement('button', 'modal-close', '×');
  const content = createElement('div');
  const previousFocus = document.activeElement;

  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Закрыть');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  function close() {
    overlay.remove();
    document.body.classList.remove('modal-open');
    document.removeEventListener('keydown', handleKeydown);
    previousFocus.focus();
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      close();
    }
  }

  overlay.addEventListener('click', (event) => {
    // Клик по тёмному фону или по кнопке «×», но не внутри окна
    if (event.target === overlay || event.target === closeButton) {
      close();
    }
  });
  document.addEventListener('keydown', handleKeydown);

  modal.append(closeButton, content);
  overlay.append(modal);
  document.body.append(overlay);
  document.body.classList.add('modal-open');
  closeButton.focus();

  return content;
}

function renderDetails(container, product) {
  const facts = createElement('dl', 'facts');
  const rows = [
    ['Бренд', product.brand || '—'],
    ['Остаток', product.stock ?? '—'],
    ['Цена', formatPrice(product)],
    ['Рейтинг', formatRating(product.rating)],
  ];

  rows.forEach(([name, value]) => {
    facts.append(createElement('dt', '', name), createElement('dd', '', value));
  });

  const description = createElement('p', '', product.description);

  container.replaceChildren(
    createImage(product),
    createElement('h2', '', product.title),
    description,
    facts,
  );

  // Свои товары пользователь описывает сам, их переводить не нужно
  if (!product.isLocal) {
    showTranslation(description, product.description);
  }
}

// Пока идёт перевод (или если он не удался), виден оригинал
async function showTranslation(element, text) {
  try {
    element.textContent = await translateToRussian(text);
  } catch (error) {
    console.error(error);
  }
}

async function showDetails(container, id) {
  container.replaceChildren(createElement('p', '', 'Загрузка...'));

  try {
    renderDetails(container, await fetchProductById(id));
  } catch (error) {
    console.error(error);

    const retryButton = createElement('button', '', 'Повторить');
    retryButton.type = 'button';
    retryButton.addEventListener('click', () => showDetails(container, id));

    container.replaceChildren(
      createElement('p', 'error', `Не удалось загрузить товар. ${error.message}`),
      retryButton,
    );
  }
}

function openProduct(product) {
  const content = openModal();

  // Добавленных вручную товаров на сервере нет, берём их из памяти
  if (product.isLocal) {
    renderDetails(content, product);
  } else {
    showDetails(content, product.id);
  }
}

/* ========== Форма добавления ========== */

function getFormData() {
  const { title, price, category, description } = elements.addForm.elements;

  return {
    title: title.value.trim(),
    price: Number(price.value),
    category: category.value,
    description: description.value.trim(),
  };
}

function validateProduct(product) {
  const errors = {};

  if (product.title.length < 3) {
    errors.title = 'Название должно быть не короче 3 символов';
  }

  if (!(product.price > 0)) {
    errors.price = 'Цена должна быть больше 0';
  }

  if (!product.category) {
    errors.category = 'Выберите категорию';
  }

  if (product.description.length < 10) {
    errors.description = 'Описание должно быть не короче 10 символов';
  }

  return errors;
}

function showFieldError(name, message = '') {
  elements.addForm.querySelector(`[data-error="${name}"]`).textContent = message;
  elements.addForm.elements[name].classList.toggle('invalid', Boolean(message));
}

function showFormErrors(errors) {
  ['title', 'price', 'category', 'description'].forEach((name) => {
    showFieldError(name, errors[name]);
  });
}

async function handleAddProduct(event) {
  event.preventDefault();
  elements.addError.textContent = '';
  elements.addSuccess.textContent = '';

  const formData = getFormData();
  const errors = validateProduct(formData);
  showFormErrors(errors);

  if (Object.keys(errors).length > 0) {
    return;
  }

  elements.addButton.disabled = true;
  elements.addButton.textContent = 'Отправка...';

  try {
    const created = await createProduct(formData);

    // Сервер всегда возвращает один и тот же id, поэтому заменяем его на уникальный
    const product = { ...formData, ...created, id: Date.now(), isLocal: true };

    saveLocalProduct(product);
    elements.addForm.reset();
    elements.addSuccess.textContent = `Товар «${product.title}» добавлен`;
    showNewProduct();
  } catch (error) {
    console.error(error);
    elements.addError.textContent = `Не удалось добавить товар. ${error.message}`;
  } finally {
    elements.addButton.disabled = false;
    elements.addButton.textContent = 'Добавить';
  }
}

// Новый товар должен быть виден в начале списка
function showNewProduct() {
  const wasFiltered = Boolean(state.query || state.category);

  clearTimeout(searchTimer);
  resetControls();

  if (wasFiltered) {
    loadProducts();
  } else {
    renderProducts();
  }
}

/* ========== Обработчики событий ========== */

function applySearch() {
  clearTimeout(searchTimer);
  const query = elements.search.value.trim();

  if (query === state.query && !state.category && !state.errorText) {
    return;
  }

  state.query = query;
  state.category = '';
  loadProducts();
}

function handleSearchInput() {
  elements.categoryFilter.value = '';
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, SEARCH_DELAY);
}

function handleSearchSubmit(event) {
  event.preventDefault();
  elements.categoryFilter.value = '';
  applySearch();
}

function handleCategoryChange() {
  clearTimeout(searchTimer);
  elements.search.value = '';
  state.query = '';
  state.category = elements.categoryFilter.value;
  loadProducts();
}

function handleSortChange() {
  state.sort = elements.sort.value;
  renderProducts();
}

function handleFavoritesChange() {
  state.onlyFavorites = elements.onlyFavorites.checked;
  renderProducts();
}

function resetControls() {
  elements.search.value = '';
  elements.categoryFilter.value = '';
  elements.sort.value = '';
  elements.onlyFavorites.checked = false;

  state.query = '';
  state.category = '';
  state.sort = '';
  state.onlyFavorites = false;
}

function handleReset() {
  clearTimeout(searchTimer);
  resetControls();
  loadProducts();
}

// Один обработчик на весь список (делегирование)
function handleListClick(event) {
  const card = event.target.closest('.card');

  if (!card) {
    return;
  }

  const product = findProduct(Number(card.dataset.id));

  if (!product) {
    return;
  }

  if (event.target.closest('[data-action="favorite"]')) {
    toggleFavorite(product);
    renderProducts();
    elements.list.querySelector(`[data-id="${product.id}"] button`)?.focus();
    return;
  }

  openProduct(product);
}

// Enter на выбранной карточке открывает её, как клик
function handleListKeydown(event) {
  if (event.key === 'Enter' && event.target.classList.contains('card')) {
    event.preventDefault();
    handleListClick(event);
  }
}

// После ошибки повторяем тот же запрос: первую или следующую страницу
function handleRetry() {
  loadProducts({ append: state.products.length > 0 });
}

function bindEvents() {
  elements.list.addEventListener('click', handleListClick);
  elements.list.addEventListener('keydown', handleListKeydown);
  elements.loadMore.addEventListener('click', () => loadProducts({ append: true }));
  elements.retry.addEventListener('click', handleRetry);
  elements.categoriesRetry.addEventListener('click', loadCategories);
  elements.searchForm.addEventListener('submit', handleSearchSubmit);
  elements.search.addEventListener('input', handleSearchInput);
  elements.categoryFilter.addEventListener('change', handleCategoryChange);
  elements.sort.addEventListener('change', handleSortChange);
  elements.onlyFavorites.addEventListener('change', handleFavoritesChange);
  elements.reset.addEventListener('click', handleReset);
  elements.addForm.addEventListener('submit', handleAddProduct);
  elements.addForm.addEventListener('input', (event) => showFieldError(event.target.name));
}

/* ========== Запуск ========== */

function init() {
  state.favorites = readStorage(FAVORITES_KEY);
  state.localProducts = readStorage(LOCAL_PRODUCTS_KEY);
  bindEvents();
  loadCategories();
  loadProducts();
}

init();