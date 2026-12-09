
import 'dotenv/config';
import swaggerAutogen from 'swagger-autogen';

const generateSwagger = swaggerAutogen({
  openapi: '3.0.0',
  autoHeaders: false,
});

const doc = {
  info: {
    title: 'Battery Shop E-commerce API',
    version: '1.0.0',
    description:
      'API documentation for the Battery Shop e-commerce backend.',
  },

  servers: [
    {
      url: `http://localhost:${process.env.PORT || 4000}`,
      description: 'Local development server',
    },
  ],

  tags: [
    { name: 'Health', description: 'Server health' },
    { name: 'Authentication', description: 'Customer authentication' },
    { name: 'Products', description: 'Battery products' },
    { name: 'Cart', description: 'Shopping cart management' },
    { name: 'Checkout', description: 'Checkout operations' },
    { name: 'Payments', description: 'Razorpay payments' },
    { name: 'Orders', description: 'Customer orders' },
    { name: 'Admin', description: 'Administrative operations' },
  ],

  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
};

const outputFile = './swagger-output.json';

// IMPORTANT: Pass the root Express application file.
// Swagger Autogen follows the Express Router structure.
const endpointsFiles = ['./src/app.js'];

try {
  await generateSwagger(outputFile, endpointsFiles, doc);

  console.log('✅ Swagger documentation generated!');
  console.log(`📄 Output: ${outputFile}`);
} catch (error) {
  console.error('❌ Swagger generation failed:', error);
  process.exitCode = 1;
}
