const test = require('node:test');
const assert = require('node:assert');
const { GitHubAnalyzer } = require('../scripts/GithubAnalyzer.js');

test('GitHubAnalyzer Test Suite', async (t) => {

  // Setup a clean instance for each test
  const analyzer = new GitHubAnalyzer('test-owner', 'test-repo');

  // Utility to mock the global fetch API
  const mockFetch = (mockResponse, ok = true, headers = {}) => {
    const encoded = new TextEncoder().encode(typeof mockResponse === 'string' ? mockResponse : JSON.stringify(mockResponse));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      }
    });
    global.fetch = async () => ({
      ok,
      headers: { get: (key) => headers[key] || null },
      json: async () => mockResponse,
      text: async () => typeof mockResponse === 'string' ? mockResponse : JSON.stringify(mockResponse),
      body: stream,
    });
  };

  await t.test('analyzeRoot() should return formatted tree', async () => {
    mockFetch([
      { type: 'file', path: 'README.md' },
      { type: 'dir', path: 'src' }
    ]);

    const result = await analyzer.analyzeRoot();
    assert.match(result, /Repository Root Structure/);
    assert.match(result, /- file: README.md/);
    assert.match(result, /- dir: src/);
  });

  await t.test('deepDive() should return truncated file contents', async () => {
    mockFetch('const x = 10;'); // 15 bytes

    const result = await analyzer.deepDive('main.js');
    assert.match(result, /--- Contents of main.js ---/);
    assert.match(result, /const x = 10;/);
  });

  await t.test('deepDive() should return error messages for failed fetches', async () => {
    // Mock failed fetch
    global.fetch = async () => ({ ok: false });
    
    const result = await analyzer.deepDive('nonexistent.js');
    assert.match(result, /\[GITHUB_ANALYZER_ERROR\]: Could not fetch nonexistent\.js/);
  });

  await t.test('processFileResponse() should intercept files over 50KB via headers', async () => {
    // Mock a response with a massive content-length header
    const mockHeaders = { 'content-length': '60000' };
    const response = {
      ok: true,
      headers: { get: (key) => mockHeaders[key] || null },
      text: async () => 'massive file content' 
    };

    const result = await analyzer.processFileResponse(response, 'huge-file.json');
    assert.match(result, /I apologize/);
    assert.match(result, /too large \(59KB\)/);
    assert.match(result, /discarded/);
  });

  await t.test('getFileContent() should fallback to master if main 404s', async () => {
    let fetchCount = 0;
    global.fetch = async (url) => {
      fetchCount++;
      if (url.includes('api.github.com/repos/')) {
        return {
          ok: true,
          json: async () => ({ default_branch: 'master' })
        };
      }
      if (url.includes('/main/')) {
        return { ok: false }; // Simulate 404 on main
      }
      if (url.includes('/master/')) {
        const encoded = new TextEncoder().encode('master branch content');
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoded);
            controller.close();
          }
        });
        return {
          ok: true,
          headers: { get: () => '100' },
          text: async () => 'master branch content',
          body: stream
        };
      }
    };

    const result = await analyzer.getFileContent('legacy.txt');
    assert.strictEqual(fetchCount, 3); // Should have fetched default branch, tried main, then master
    assert.strictEqual(result, 'master branch content');
  });

  await t.test('getFileContent() should try default branch if different', async () => {
    // Create a fresh analyzer instance for this test
    const freshAnalyzer = new GitHubAnalyzer('test-owner', 'test-repo');
    
    let fetchCount = 0;
    global.fetch = async (url) => {
      fetchCount++;
      if (url.includes('api.github.com/repos/')) {
        return {
          ok: true,
          json: async () => ({ default_branch: 'develop' })
        };
      }
      if (url.includes('/main/') || url.includes('/master/')) {
        return { ok: false }; // Simulate 404 on main and master
      }
      if (url.includes('/develop/')) {
        const encoded = new TextEncoder().encode('develop branch content');
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoded);
            controller.close();
          }
        });
        return {
          ok: true,
          headers: { get: () => '100' },
          text: async () => 'develop branch content',
          body: stream
        };
      }
    };

    const result = await freshAnalyzer.getFileContent('legacy.txt');
    assert.strictEqual(fetchCount, 4); // API call + main + master + develop
    assert.strictEqual(result, 'develop branch content');
  });

  await t.test('sanitizePath() should prevent directory traversal', async () => {
    assert.strictEqual(analyzer.sanitizePath('README.md'), 'README.md');
    assert.strictEqual(analyzer.sanitizePath('src/main.js'), 'src/main.js');
    assert.throws(() => analyzer.sanitizePath('../README.md'), /directory traversal not allowed/);
    assert.throws(() => analyzer.sanitizePath('src/../../../etc/passwd'), /directory traversal not allowed/);
    assert.throws(() => analyzer.sanitizePath('file//with//double'), /malformed path/);
    assert.strictEqual(analyzer.sanitizePath('/leading/slash'), 'leading/slash');
  });

  await t.test('constructor should validate and encode owner/repo', async () => {
    // Valid names
    const validAnalyzer = new GitHubAnalyzer('user123', 'repo-name');
    assert.strictEqual(validAnalyzer.owner, 'user123');
    assert.strictEqual(validAnalyzer.repo, 'repo-name');
    
    // Invalid names
    assert.throws(() => new GitHubAnalyzer('', 'repo'), /required/);
    assert.throws(() => new GitHubAnalyzer('user', ''), /required/);
    assert.throws(() => new GitHubAnalyzer('user@domain', 'repo'), /format/);
    assert.throws(() => new GitHubAnalyzer('user', 'repo/with/slash'), /format/);
    assert.throws(() => new GitHubAnalyzer('user.name', 'repo'), /format/);
    assert.throws(() => new GitHubAnalyzer('user_name', 'repo'), /format/);
    assert.throws(() => new GitHubAnalyzer('user--name', 'repo'), /format/);
    assert.throws(() => new GitHubAnalyzer('-user', 'repo'), /format/);
    assert.throws(() => new GitHubAnalyzer('user-', 'repo'), /format/);
    
    // Encoding
    const encodedAnalyzer = new GitHubAnalyzer('user123', 'repo456');
    assert.strictEqual(encodedAnalyzer.owner, 'user123'); // no encoding needed
    assert.strictEqual(encodedAnalyzer.repo, 'repo456');
  });

  await t.test('processFileResponse() should reject large files without content-length header', async () => {
    const largeContent = 'x'.repeat(60000); // 60KB
    const encoded = new TextEncoder().encode(largeContent);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      }
    });
    const response = {
      ok: true,
      headers: { get: () => null }, // no content-length
      body: stream
    };
    const result = await analyzer.processFileResponse(response, 'large-file.txt');
    assert.match(result, /too large/);
  });

  await t.test('fetchWithTimeout() should throw on timeout', async () => {
    global.fetch = async () => { throw { name: 'AbortError' }; };
    await assert.rejects(async () => await analyzer.fetchWithTimeout('http://example.com'), /timed out/);
  });

  await t.test('checkRateLimit() should throw on 429 status', async () => {
    const mockResponse = { status: 429, headers: { get: () => '0' } };
    assert.throws(() => analyzer.checkRateLimit(mockResponse), /rate limit exceeded/);
  });

  // Cleanup
  t.afterEach(() => {
    global.fetch = undefined;
  });
});
